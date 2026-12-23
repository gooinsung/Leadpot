package com.leadpot.lead;

import java.math.BigDecimal;
import java.time.DateTimeException;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import com.leadpot.common.error.InvalidSubmissionException;
import com.leadpot.form.BlockType;
import com.leadpot.form.Form;
import com.leadpot.form.FormBlock;
import com.leadpot.lead.dto.LeadTransferRequest;

/** 받는 폼의 블록으로 답변을 다시 만든다. 라벨과 f1 등의 변수키는 폼 사이에서 같은 의미를 보장하지 않는다. */
final class TransferAnswers {
    private TransferAnswers() {}

    static List<Map<String, Object>> build(Lead source, Form target, LeadTransferRequest request) {
        List<Map<String, Object>> results = new ArrayList<>();
        var keys = new HashSet<String>();
        var indices = request.sourceIndices() == null ? Map.<String, Integer>of() : request.sourceIndices();
        boolean any = false;
        for (var block : target.getBlocks()) {
            if (!block.producesAnswer() || block.answerLabel().isBlank()) continue;
            String key = block.getId().toString();
            keys.add(key);
            String value = text(request.answers().get(key)).strip();
            var answer = answer(block, value);
            if (indices.containsKey(key)) {
                Integer index = indices.get(key);
                var original = source.getAnswers();
                if (index == null || original == null || index < 0 || index >= original.size()) {
                    throw new InvalidSubmissionException("원본 답변을 확인할 수 없습니다. 리드를 다시 열어주세요.");
                }
                var mapped = original.get(index);
                // 주소를 수정하면 원본의 우편번호·상세주소 등이 외부 전송에 섞이지 않아야 한다.
                if (Set.of("address", "address_detail").contains(answer.get("fieldType"))
                        && !value.isBlank() && value.equals(text(mapped.get("value")).strip())) {
                    for (String part : List.of("address", "addressDetail", "addressParts")) {
                        if (mapped.get(part) != null) answer.put(part, mapped.get(part));
                    }
                }
            }
            results.add(answer);
            any |= !value.isBlank();
        }
        if (!keys.containsAll(request.answers().keySet()) || !keys.containsAll(indices.keySet())) {
            throw new InvalidSubmissionException("받는 폼에 없는 항목입니다. 폼을 다시 선택해주세요.");
        }
        if (!any) throw new InvalidSubmissionException("접수할 답변을 하나 이상 입력해주세요.");
        return results;
    }

    static Map<String, Object> answer(FormBlock block, String value) {
        boolean step = block.getBlockType() == BlockType.CHOICE;
        var options = step ? block.getContent() : block.getOptions();
        if (options == null) options = Map.of();
        String label = block.answerLabel();
        String type = step ? text(options.getOrDefault("answerType", options.get("selectType"))) : text(block.getFieldType());
        if (type.isBlank()) type = step ? "single" : "text";
        boolean required = step ? Boolean.TRUE.equals(options.get("required")) : block.isRequired();
        if (required && value.isBlank()) throw new InvalidSubmissionException("'" + label + "' 필수 항목이 비어 있습니다.");

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("label", label);
        result.put("fieldType", type);
        result.put("value", value);
        if (block.getVarKey() != null) result.put("varKey", block.getVarKey());
        if (value.isBlank()) return result;

        LeadService.checkFormat(type, value, label);
        switch (type) {
            case "number" -> checkNumber(label, value, options);
            case "date" -> checkDate(label, value, options);
            case "select", "single", "radio", "list_single", "multi", "checkbox", "list_multi", "button_choice", "radio_group" -> {
                var choices = choices(options, step, type);
                if ("radio_group".equals(type)) {
                    result.put("groupAnswers", groupAnswers(label, value, list(options.get("rows")), choices, required));
                } else {
                    boolean multi = Set.of("multi", "checkbox", "list_multi").contains(type)
                            || ("button_choice".equals(type) && Boolean.TRUE.equals(options.get("multiple")));
                    if (!(multi ? validMulti(value, choices) : choices.contains(value))) throw invalidChoice(label);
                }
            }
            default -> { }
        }
        return result;
    }

    /** 공개 폼의 choiceSaveValue와 같이 표시명과 별도 저장값을 구별한다. */
    private static List<String> choices(Map<String, Object> options, boolean step, String type) {
        var items = list(options.get(step ? "options" : "choices"));
        var overrides = list(options.get("saveValues"));
        var values = new ArrayList<String>();
        for (int i = 0; i < items.size(); i++) {
            Object item = items.get(i);
            String label;
            String saveAs;
            if (step && item instanceof Map<?, ?> opt) {
                if ("single".equals(type) && !text(opt.get("blockMessage")).isBlank()) continue;
                label = text(opt.get("label"));
                saveAs = text(opt.get("saveAs")).strip();
            } else {
                label = text(item);
                saveAs = i < overrides.size() ? text(overrides.get(i)).strip() : "";
            }
            if (label.isEmpty()) label = "선택지 " + (i + 1);
            values.add(saveAs.isEmpty() ? label : saveAs);
        }
        return values;
    }

    /** 선택지 자체에 쉼표가 있어도 구분자로 잘라 버리지 않고 저장 순서대로 비교한다. */
    private static boolean validMulti(String value, List<String> choices) {
        Set<Integer> positions = new HashSet<>(Set.of(0));
        for (String choice : choices) {
            for (int start : List.copyOf(positions)) {
                String next = start == 0 ? choice : ", " + choice;
                if (value.startsWith(next, start)) positions.add(start + next.length());
            }
            if (positions.contains(value.length())) return true;
        }
        return false;
    }

    /** 외부 DB의 행별 매핑을 위해 받는 폼의 질문 순서대로 groupAnswers를 복원한다. */
    private static List<String> groupAnswers(String label, String value, List<?> rows, List<String> choices, boolean required) {
        List<String> parts = new ArrayList<>();
        int offset = 0;
        for (int i = 0; i < rows.size(); i++) {
            String row = text(rows.get(i));
            if (row.isEmpty()) row = "질문 " + (i + 1);
            String prefix = (offset == 0 ? "" : " / ") + row + ": ";
            String found = "";
            for (String choice : choices) {
                String token = prefix + choice;
                int end = offset + token.length();
                if (choice.length() > found.length() && value.startsWith(token, offset)
                        && (end == value.length() || value.startsWith(" / ", end))) found = choice;
            }
            if (required && found.isEmpty()) throw invalidChoice(label);
            if (!found.isEmpty()) offset += prefix.length() + found.length();
            parts.add(found);
        }
        if (offset != value.length()) throw invalidChoice(label);
        return parts;
    }

    private static void checkNumber(String label, String value, Map<String, Object> options) {
        BigDecimal n = new BigDecimal(value);
        BigDecimal min = numberBound(options.get("minNumber"));
        BigDecimal max = numberBound(options.get("maxNumber"));
        if ((min != null && n.compareTo(min) < 0) || (max != null && n.compareTo(max) > 0)) {
            throw new InvalidSubmissionException("'" + label + "' 숫자 범위를 확인해주세요.");
        }
    }

    private static BigDecimal numberBound(Object spec) {
        try { return new BigDecimal(text(spec).trim()); }
        catch (NumberFormatException e) { return null; }
    }

    private static void checkDate(String label, String value, Map<String, Object> options) {
        try {
            LocalDate date = LocalDate.parse(value);
            LocalDate min = dateBound(text(options.get("minDate")));
            LocalDate max = dateBound(text(options.get("maxDate")));
            if ((min == null || !date.isBefore(min)) && (max == null || !date.isAfter(max))) return;
        } catch (DateTimeException e) {
            // 유효하지 않은 일자
        }
        throw new InvalidSubmissionException("'" + label + "' 날짜와 허용 범위를 확인해주세요.");
    }

    private static LocalDate dateBound(String spec) {
        if (spec.matches("[+-]?[0-9]{1,9}")) return LocalDate.now(ZoneId.of("Asia/Seoul")).plusDays(Long.parseLong(spec));
        return spec.isBlank() ? null : LocalDate.parse(spec);
    }

    private static InvalidSubmissionException invalidChoice(String label) {
        return new InvalidSubmissionException("'" + label + "' 항목의 선택지를 다시 확인해주세요.");
    }

    private static List<?> list(Object o) { return o instanceof List<?> l ? l : List.of(); }
    private static String text(Object o) { return o == null ? "" : o.toString(); }
}
