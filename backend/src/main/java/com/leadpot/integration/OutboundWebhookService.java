package com.leadpot.integration;

import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.Locale;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import com.leadpot.auth.User;
import com.leadpot.auth.UserRepository;
import com.leadpot.common.error.InvalidSubmissionException;
import com.leadpot.form.Form;
import com.leadpot.lead.Lead;

import jakarta.annotation.PreDestroy;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.json.JsonMapper;

/**
 * 아웃바운드 웹훅 — 우리 쪽에 리드가 접수되면 <b>외부 URL 로 GET/POST 호출</b>해 전달한다
 * (인바운드 웹훅({@code lead.webhook} 패키지)의 반대 방향).
 *
 * <p>설정은 리드폼별 {@code settingsConfig}(JSONB) 의 {@code outboundWebhook*} 키에 있다
 * (구글시트 연동과 같은 패턴 — 스키마 변경 없이 확장). 결과는 리드 하나당 <b>최신 1건만</b>
 * {@link Lead} 에 남긴다(재시도하면 덮어씀) — 발송 이력 테이블이 아니다.
 *
 * <p>새 리드 접수 시의 발송은 {@link NotificationService}·{@code AfterCommitSms} 와 같은 원칙:
 * 트랜잭션 커밋 <b>이후</b> 전용 스레드에서 best-effort 로 보낸다(제출 응답을 막지 않는다).
 * 마케터가 누르는 '재시도'는 그 자리에서 결과를 봐야 하므로 동기로 호출한다.
 */
@Service
public class OutboundWebhookService {

    private static final Logger log = LoggerFactory.getLogger(OutboundWebhookService.class);
    private static final int MAX_RESPONSE_LEN = 1000;

    private static final JsonMapper JSON = JsonMapper.builder()
            .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS).build();
    // 지정한 업체 이외의 주소로 리드가 넘어가지 않도록 배분 모드에서는 리다이렉트를 따르지 않는다.
    private final HttpClient targetHttp = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();

    private final OutboundWebhookResultWriter resultWriter;
    private final HttpClient http = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(5))
            .followRedirects(HttpClient.Redirect.NORMAL)
            .build();
    private final ExecutorService executor = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "outbound-webhook");
        t.setDaemon(true);
        return t;
    });

    private final UserRepository users;
    private final SingleOutboundQuota quota;

    public OutboundWebhookService(OutboundWebhookResultWriter resultWriter, UserRepository users, SingleOutboundQuota quota) {
        this.quota = quota;
        this.users = users;
        this.resultWriter = resultWriter;
    }

    @PreDestroy
    void shutdown() {
        executor.shutdown();
    }

    /** 단일 전송은 HTTP 2xx, 배분 전송은 업체별 성공 조건까지 확인한다. */
    public record Result(boolean success, Integer code, String body, boolean blocked) {
        public Result(boolean success, Integer code, String body) {
            this(success, code, body, false);
        }

        String status() {
            return success ? "SUCCESS" : "FAILED";
        }
    }

    /**
     * 새 리드 접수 시 호출(제출 트랜잭션 내부). 연동이 꺼져 있으면 아무 일도 하지 않는다.
     * 파라미터는 지금(트랜잭션 안에서) 스냅샷으로 확정한다 — 커밋 후 스레드는 엔티티를 못 읽는다.
     */
    public void dispatchOnLead(Form form, Lead lead) {
        if (!singleActive(form)) {
            return;
        }
        try {
            String url = str(form.getSettingsConfig().get("outboundWebhookUrl"));
            String method = method(form);
            Prepared params = prepare(form, lead);
            Long leadId = lead.getId();
            runAfterCommit(() -> {
                Result r = call(form, url, method, params, true);
                if (!r.success()) {
                    log.warn("아웃바운드 웹훅 실패(lead={}, form={}): HTTP {} {}",
                            leadId, form.getId(), r.code(), cut(r.body(), 200));
                }
                resultWriter.write(leadId, r);
            });
        } catch (RuntimeException e) {
            log.warn("아웃바운드 웹훅 준비 실패(form={}): {}", form.getId(), e.toString());
        }
    }

    /**
     * 마케터가 누른 '재시도' — 동기 호출, 호출한 스레드에서 바로 결과를 돌려준다.
     * 호출부(LeadService)가 이미 활성 트랜잭션 안에 있으므로 결과는 그 트랜잭션에서 lead 에 직접 반영한다.
     */
    public Result retry(Form form, Lead lead) {
        if (!singleActive(form)) {
            throw new InvalidSubmissionException("이 리드폼은 외부 API 전달 연동이 꺼져 있습니다.");
        }
        String url = str(form.getSettingsConfig().get("outboundWebhookUrl"));
        String method = method(form);
        Prepared params = prepare(form, lead);
        return call(form, url, method, params, false);
    }

    /** 일괄 전송 대기 표시 — 큐에 넣은 리드를 이 상태로 먼저 찍어 두면, 두 번 눌러도 '미전송' 조회에 다시 잡히지 않는다. */
    public static final String STATUS_PENDING = "PENDING";

    /**
     * 외부 API 전달 연동을 켜기 <b>전에</b> 들어와 한 번도 전송되지 않은 리드들을 지금 보낸다(사용자 지시 2026-11-06).
     * 호출부(LeadService)의 트랜잭션 안에서 파라미터를 스냅샷으로 확정하고 리드를 {@link #STATUS_PENDING} 으로 찍은 뒤,
     * 커밋 후 전용 스레드에서 <b>한 건씩 순서대로</b> 보낸다(받는 쪽에 몰아서 쏘지 않는다). 결과는 건별로 덮어쓴다.
     * 서버가 도중에 재시작되면 남은 건은 PENDING 으로 남는다 — 리드 상세의 [재시도]로 개별 전송할 수 있다.
     *
     * @return 큐에 넣은 건수
     */
    public int dispatchBulk(Form form, List<Lead> leads) {
        if (!singleActive(form)) {
            throw new InvalidSubmissionException("이 리드폼은 외부 API 전달 연동이 꺼져 있습니다.");
        }
        String url = str(form.getSettingsConfig().get("outboundWebhookUrl"));
        String method = method(form);
        Instant now = Instant.now();
        List<Map.Entry<Long, Prepared>> jobs = new java.util.ArrayList<>();
        for (Lead lead : leads) {
            jobs.add(Map.entry(lead.getId(), prepare(form, lead)));
            lead.setOutboundWebhookResult(STATUS_PENDING, null, null, now);
        }
        if (jobs.isEmpty()) {
            return 0;
        }
        runAfterCommit(() -> {
            int failed = 0;
            for (Map.Entry<Long, Prepared> job : jobs) {
                Result r;
                try {
                    r = call(form, url, method, job.getValue(), true);
                } catch (RuntimeException e) {
                    r = new Result(false, null, e.toString());
                }
                if (!r.success()) {
                    failed++;
                }
                resultWriter.write(job.getKey(), r);
            }
            log.info("아웃바운드 웹훅 일괄 전송 완료(form={}): {}건 중 실패 {}건", form.getId(), jobs.size(), failed);
        });
        return jobs.size();
    }

    /** 예약 이후 수신 주소가 바뀐 경우 다른 업체로 보내지 않는다. */
    public String targetHash(Form form) {
        if (!singleActive(form)) throw new InvalidSubmissionException("외부 API 전달 연동이 꺼져 있습니다.");
        return com.leadpot.form.WebhookTokens.hash(str(form.getSettingsConfig().get("outboundWebhookUrl")));
    }

    public boolean singleActive(Form form) {
        Map<String, Object> fs = form.getSettingsConfig();
        return fs != null && !OutboundTarget.routing(form) && Boolean.TRUE.equals(fs.get("outboundWebhookEnabled"))
                && notBlank(str(fs.get("outboundWebhookUrl")));
    }

    private String method(Form form) {
        String m = str(form.getSettingsConfig().get("outboundWebhookMethod"));
        return "POST".equalsIgnoreCase(m) ? "POST" : "GET";
    }

    /**
     * {@code outboundWebhookParams}(파라미터명·값 소스 목록)를 이 리드 값으로 채운다.
     * source: {@code fixed}(고정값) · {@code answer}(varKey 로 답변 찾기) ·
     * {@code builtin}(ip·leadId·submittedAt·formName·userAgent·referer).
     * {@code part}(answer 전용, '주소 + 상세주소' 항목): {@code address}=주소만 · {@code detail}=상세주소만 ·
     * 없으면 합친 값 그대로 — 받는 쪽이 주소·상세주소를 서로 다른 항목으로 받는 경우용(사용자 지시 2026-10-16).
     * '라디오 묶음' 항목은 {@code row:N}(0부터) 으로 N번째 질문의 답만 보낸다({@code rowLabel} 은 옛 리드용 질문명).
     * '주소'·'주소 + 상세주소' 항목은 {@code part=tpl} + {@code addrTemplate}(예: {@code {우편번호} {지번} {상세주소}})으로
     * 주소 조각을 직접 조합해 보낸다({@link #addressTemplateValue}).
     * {@code digitsOnly=true} 면 값에서 숫자만 남긴다 — 텐핑 {@code {#ITEM_NOH#}} 처럼
     * 하이픈 없는 연락처를 요구하는 곳용(공개 폼 3칸 연락처는 {@code 010-1234-5678} 로 저장된다).
     */
    private Map<String, String> buildParams(Form form, Lead lead, Object raw) {
        Map<String, String> out = new LinkedHashMap<>();
        if (!(raw instanceof List<?> list)) {
            return out;
        }
        Map<String, Map<String, Object>> answersByVarKey = new LinkedHashMap<>();
        if (lead.getAnswers() != null) {
            for (Map<String, Object> a : lead.getAnswers()) {
                Object vk = a.get("varKey");
                if (vk != null) {
                    answersByVarKey.put(vk.toString(), a);
                }
            }
        }
        for (Object o : list) {
            if (!(o instanceof Map<?, ?> m)) {
                continue;
            }
            String name = str(m.get("name"));
            if (name.isBlank()) {
                continue;
            }
            String source = str(m.get("source"));
            String value = switch (source) {
                case "answer" -> "tpl".equals(str(m.get("part")))
                        ? addressTemplateValue(answersByVarKey.get(str(m.get("varKey"))), str(m.get("addrTemplate")))
                        : answerValue(answersByVarKey.get(str(m.get("varKey"))), str(m.get("part")), str(m.get("rowLabel")));
                case "uniqueKey" -> uniqueKey(lead, str(m.get("timeFormat")), str(m.get("suffix")), str(m.get("ipDigits")));
                case "builtin" -> builtinValue(str(m.get("value")), form, lead);
                default -> str(m.get("value")); // fixed
            };
            if (!"uniqueKey".equals(source) && Boolean.TRUE.equals(m.get("digitsOnly"))) {
                value = value.replaceAll("\\D", "");
            }
            out.put(name, value);
        }
        return out;
    }

    /**
     * 답변 값. {@code part} 가 address/detail 이면 '주소 + 상세주소' 항목이 접수 때 따로 남긴
     * {@code address}·{@code addressDetail} 을 쓴다. 이 기능 전에 접수된 리드엔 그 키가 없어
     * 합친 값을 다시 가를 수 없으므로 주소 쪽에 합친 값 전체, 상세주소 쪽은 빈 값으로 보낸다.
     * {@code row:N} 이면 '라디오 묶음' 항목이 따로 남긴 {@code groupAnswers[N]} 을 쓴다. 그 키가 없는 옛 리드는
     * "질문: 답 / 질문: 답" 에서 {@code rowLabel} 로 시작하는 조각을 찾아 답만 떼어 보낸다(없으면 빈 값).
     */
    static String answerValue(Map<String, Object> answer, String part, String rowLabel) {
        if (answer == null) {
            return "";
        }
        String whole = str(answer.get("value"));
        if (part.startsWith("row:")) {
            return groupRowValue(answer, whole, part.substring(4), rowLabel);
        }
        return switch (part) {
            case "address" -> answer.containsKey("address") ? str(answer.get("address")) : whole;
            case "detail" -> str(answer.get("addressDetail"));
            default -> whole;
        };
    }

    private static final Pattern ZONECODE_PREFIX = Pattern.compile("^\\((\\d{5})\\)\\s*");

    /**
     * 주소 조각 직접 조합 — {@code {우편번호} {도로명} {지번} {상세주소} {건물명} {법정동}} 을 채운다(사용자 지시 2026-10-20).
     * 공개 폼이 주소 검색 때 남긴 {@code addressParts} 를 쓴다. 그 키가 없는 리드(이 기능 전 접수·검색 없이 들어온 값)는
     * 저장 문자열 {@code (우편번호) 주소} 에서 우편번호만 떼고, 나머지 주소를 도로명·지번 자리에 함께 넣는다
     * (어느 쪽인지 다시 알 수 없어서 — 빈 값보다 낫다). 빈 조각 때문에 생긴 겹친 공백은 하나로 줄인다.
     */
    static String addressTemplateValue(Map<String, Object> answer, String template) {
        if (answer == null || template.isBlank()) {
            return "";
        }
        Map<String, String> v = new LinkedHashMap<>();
        if (answer.get("addressParts") instanceof Map<?, ?> p) {
            v.put("우편번호", str(p.get("zonecode")));
            v.put("도로명", str(p.get("road")));
            v.put("지번", str(p.get("jibun")));
            v.put("상세주소", str(p.get("detail")));
            v.put("건물명", str(p.get("building")));
            v.put("법정동", str(p.get("bname")));
        } else {
            String base = answer.containsKey("address") ? str(answer.get("address")) : str(answer.get("value"));
            Matcher zm = ZONECODE_PREFIX.matcher(base);
            String zone = zm.find() ? zm.group(1) : "";
            String rest = zm.replaceFirst("").trim();
            v.put("우편번호", zone);
            v.put("도로명", rest);
            v.put("지번", rest);
            v.put("상세주소", str(answer.get("addressDetail")));
            v.put("건물명", "");
            v.put("법정동", "");
        }
        String out = template;
        for (Map.Entry<String, String> e : v.entrySet()) {
            out = out.replace("{" + e.getKey() + "}", e.getValue());
        }
        return out.replaceAll("[ \\t]+", " ").trim();
    }

    private static String groupRowValue(Map<String, Object> answer, String whole, String index, String rowLabel) {
        int i;
        try {
            i = Integer.parseInt(index);
        } catch (NumberFormatException e) {
            return "";
        }
        if (answer.get("groupAnswers") instanceof List<?> rows) {
            return i >= 0 && i < rows.size() ? str(rows.get(i)) : "";
        }
        if (rowLabel.isBlank()) {
            return "";
        }
        String prefix = rowLabel + ": ";
        for (String seg : whole.split(" / ")) {
            if (seg.startsWith(prefix)) {
                return seg.substring(prefix.length());
            }
        }
        return "";
    }

    private static Instant submissionTime(Lead lead) {
        return lead.getOutboundScheduledAt() != null ? lead.getOutboundScheduledAt() : lead.getCreatedAt();
    }

    private String builtinValue(String key, Form form, Lead lead) {
        return switch (key) {
            case "ip" -> nn(lead.getSubmitterIp());
            case "leadId" -> String.valueOf(lead.getId());
            case "submittedAt" -> submissionTime(lead) != null ? submissionTime(lead).toString() : "";
            case "formName" -> nn(form.getName());
            case "userAgent" -> nn(lead.getUserAgent());
            case "landingUrl" -> lead.getLandingPageId() == null ? "" : users.findById(form.getOwnerId())
                    .map(User::getSubdomain).filter(s -> !s.isBlank())
                    .map(s -> "https://" + s + ".leadpot.kr/" + lead.getLandingPageId()).orElse("");
            case "referer" -> nn(lead.getReferer());
            default -> "";
        };
    }

    // 재전송도 최초 저장된 접수 시각을 사용한다. 포맷은 관리자 선택지만 허용한다.
    static String uniqueKey(Lead lead, String timeFormat, String suffix, String ipDigits) {
        String pattern = switch (timeFormat) {
            case "short" -> "yyMMddHHmmss";
            case "date" -> "yyyyMMdd";
            case "none" -> "";
            default -> "yyyyMMddHHmmss";
        };
        String prefix = DateTimeFormatter.ofPattern(pattern, Locale.ROOT)
                .withZone(ZoneId.of("Asia/Seoul")).format(submissionTime(lead));
        if ("leadId".equals(suffix)) return prefix + lead.getId();
        String digits = nn(lead.getSubmitterIp()).replaceAll("[^0-9]", "");
        if (digits.isEmpty()) {
            throw new InvalidSubmissionException("고유 키를 생성할 접속 IP 숫자가 없습니다.");
        }
        int n = ipDigits.matches("[1-9]|1[0-2]") ? Integer.parseInt(ipDigits) : 6;
        String padded = "0".repeat(n) + digits;
        return prefix + padded.substring(padded.length() - n);
    }

    // 키를 만들 수 없는 건만 실패 처리한다. 일괄 전송의 나머지 건은 계속 진행한다.
    private record Prepared(Map<String, String> params, String error) {}

    private Prepared prepare(Form form, Lead lead) {
        try {
            return new Prepared(buildParams(form, lead, form.getSettingsConfig().get("outboundWebhookParams")), null);
        } catch (InvalidSubmissionException e) {
            return new Prepared(Map.of(), e.getMessage());
        }
    }

    /** 리드·업체별 전달. code=0은 전송 전 실패, null은 재전송에 앞서 확인이 필요한 결과다. */
    public Result sendTarget(Form form, Lead lead, OutboundTarget target) {
        if (!OutboundTarget.active(form) || !target.enabled()) {
            return new Result(false, 0, "외부 DB 배분 또는 전송처가 비활성 상태입니다.");
        }
        HttpRequest req;
        try {
            req = request(target.url(), target.method(), buildParams(form, lead, target.params()));
        } catch (InvalidSubmissionException e) {
            return new Result(false, 0, e.getMessage());
        } catch (RuntimeException e) {
            return new Result(false, 0, "전송 주소와 파라미터 설정을 확인해주세요.");
        }

        try {
            HttpResponse<String> response = targetHttp.send(req, HttpResponse.BodyHandlers.ofString());
            int code = response.statusCode();
            // 응답 본문에는 리드 정보·인증값이 있을 수 있으므로 판정에만 사용한다.
            if (code >= 500 || code == 408) {
                return new Result(false, null, "수신 여부 확인 필요 (HTTP " + code + ")");
            }
            if (code / 100 != 2) return new Result(false, code, "전송처가 요청을 거절했습니다.");
            boolean accepted = switch (target.successMode()) {
                case "HTTP" -> true;
                case "CONTAINS" -> response.body().contains(target.successValue());
                case "JSON" -> matchesJson(response.body(), target);
                default -> false;
            };
            return new Result(accepted, code, accepted ? "전송 성공" : "전송처의 성공 판정 조건과 일치하지 않습니다.");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return new Result(false, null, "전송이 중단됐습니다. 수신 여부를 확인해주세요.");
        } catch (Exception e) {
            return new Result(false, null, "응답을 확인하지 못했습니다. 전송처의 수신 여부를 확인해주세요.");
        }
    }

    private static boolean matchesJson(String body, OutboundTarget target) {
        var root = JSON.readTree(body);
        if (root == null || !root.isObject()) throw new IllegalArgumentException("JSON 객체 응답이 필요합니다.");
        var field = root.get(target.successField());
        return field != null && !field.isNull() && field.isValueNode()
                && target.successValue().equals(field.asString());
    }

    private static HttpRequest request(String url, String method, Map<String, String> params) {
        String encoded = encode(params);
        HttpRequest.Builder b = HttpRequest.newBuilder().timeout(Duration.ofSeconds(8));
        if ("POST".equals(method)) {
            return b.uri(URI.create(url))
                    .header("Content-Type", "application/x-www-form-urlencoded")
                    .POST(HttpRequest.BodyPublishers.ofString(encoded))
                    .build();
        }
        String sep = url.contains("?") ? "&" : "?";
        return b.uri(URI.create(encoded.isEmpty() ? url : url + sep + encoded)).GET().build();
    }

    private Result call(Form form, String url, String method, Prepared prepared, boolean queued) {
        if (prepared.error() != null) return new Result(false, null, prepared.error());
        try {
            HttpRequest req = request(url, method, prepared.params());
            // 대기 중 무제한에서 한도 적용으로 바뀐 경우에도 현재 설정을 확인한다.
            var slot = queued || SingleOutboundQuota.configured(form.getSettingsConfig())
                    ? quota.reserve(form.getId(), url) : new SingleOutboundQuota.Slot(null, null);
            if (slot.blocked() != null) return new Result(false, null, slot.blocked(), true);
            boolean delivered = false;
            try {
                HttpResponse<String> res = http.send(req, HttpResponse.BodyHandlers.ofString());
                delivered = res.statusCode() / 100 == 2;
                return new Result(delivered, res.statusCode(), cut(res.body(), MAX_RESPONSE_LEN));
            } finally {
                if (!delivered && slot.day() != null) quota.release(form.getId(), slot.day());
            }
        } catch (Exception e) {
            return new Result(false, null, e.getClass().getSimpleName() + ": " + e.getMessage());
        }
    }

    private static String encode(Map<String, String> params) {
        StringBuilder sb = new StringBuilder();
        for (Map.Entry<String, String> e : params.entrySet()) {
            if (sb.length() > 0) {
                sb.append('&');
            }
            sb.append(URLEncoder.encode(e.getKey(), StandardCharsets.UTF_8))
                    .append('=')
                    .append(URLEncoder.encode(nn(e.getValue()), StandardCharsets.UTF_8));
        }
        return sb.toString();
    }

    private void runAfterCommit(Runnable task) {
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    executor.submit(guarded(task));
                }
            });
        } else {
            executor.submit(guarded(task));
        }
    }

    private Runnable guarded(Runnable task) {
        return () -> {
            try {
                task.run();
            } catch (RuntimeException e) {
                log.warn("아웃바운드 웹훅 발송 중 오류: {}", e.toString());
            }
        };
    }

    private static boolean notBlank(String s) {
        return s != null && !s.isBlank();
    }

    private static String nn(String s) {
        return s == null ? "" : s;
    }

    private static String str(Object o) {
        return o == null ? "" : o.toString();
    }

    private static String cut(String s, int max) {
        if (s == null) {
            return "";
        }
        return s.length() > max ? s.substring(0, max) + "…" : s;
    }
}
