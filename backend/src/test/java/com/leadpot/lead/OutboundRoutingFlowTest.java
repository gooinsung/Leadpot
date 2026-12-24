package com.leadpot.lead;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.net.InetSocketAddress;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

import com.leadpot.auth.User;
import com.leadpot.auth.UserRepository;
import com.leadpot.common.security.JwtService;
import com.leadpot.form.FormRepository;
import com.sun.net.httpserver.HttpServer;

/** 공개 접수 → 실제 분배 작업 → 로컬 수신처 → 마케터 조회를 별도 DB에서 검증한다. */
@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:routing_flow;DB_CLOSE_DELAY=-1;MODE=PostgreSQL")
@AutoConfigureMockMvc
class OutboundRoutingFlowTest {
    @Autowired MockMvc mvc;
    @Autowired JwtService jwt;
    @Autowired UserRepository users;
    @Autowired FormRepository forms;
    @Autowired LeadRepository leads;

    @Test
    void alternateUntilDailyCapsAndRetainOverflow() throws Exception {
        List<String> received = new CopyOnWriteArrayList<>();
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            received.add(exchange.getRequestURI().toString());
            exchange.sendResponseHeaders(200, -1);
            exchange.close();
        });
        server.start();
        try {
            User owner = user("routing-owner");
            String auth = token(owner);
            String other = token(user("routing-other"));
            String a = UUID.randomUUID().toString();
            String b = UUID.randomUUID().toString();
            String base = "http://127.0.0.1:" + server.getAddress().getPort();
            mvc.perform(post("/api/forms").header("Authorization", auth).contentType(MediaType.APPLICATION_JSON)
                    .content("""
                            {"name":"교대 접수","formType":"BASIC","blocks":[],"settingsConfig":{
                              "notifyEnabled":false,"outboundRoutingEnabled":true,"outboundWebhookEnabled":false,
                              "outboundMode":"ROUND_ROBIN","outboundNotifyComplete":false,
                              "outboundTargets":[
                                {"id":"%s","name":"A","enabled":true,"url":"%s/A","method":"GET",
                                 "params":[{"name":"idA","source":"builtin","value":"leadId"}],
                                 "dailyLimit":7,"autoResume":true,"successMode":"HTTP"},
                                {"id":"%s","name":"B","enabled":true,"url":"%s/B","method":"GET",
                                 "params":[{"name":"idB","source":"builtin","value":"leadId"}],
                                 "dailyLimit":3,"autoResume":true,"successMode":"HTTP"}
                              ]}}
                            """.formatted(a, base, b, base)))
                    .andExpect(status().isCreated())
                    .andExpect(jsonPath("$.settingsConfig.outboundTargets[1].id").value(b));
            Long formId = forms.findByOwnerIdOrderByUpdatedAtDesc(owner.getId()).getFirst().getId();
            mvc.perform(get("/api/public/forms/{id}", formId))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.settingsConfig").doesNotExist());

            for (int i = 0; i < 11; i++) {
                mvc.perform(post("/api/public/leads").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"formId\":" + formId + "}")).andExpect(status().isCreated());
            }
            List<Lead> rows = awaitResults(formId);
            assertThat(rows).hasSize(11);
            assertThat(rows.get(10).getOutboundWebhookStatus()).isEqualTo("HELD");
            assertThat(rows.get(10).getOutboundTargetId()).isNull();
            List<String> expected = new ArrayList<>();
            String order = "ABABABAAAA";
            for (int i = 0; i < order.length(); i++) {
                Lead lead = rows.get(i);
                char name = order.charAt(i);
                assertThat(lead.getOutboundWebhookStatus()).isEqualTo("SUCCESS");
                assertThat(lead.getOutboundTargetId()).isEqualTo(name == 'A' ? a : b);
                expected.add("/" + name + "?id" + name + "=" + lead.getId());
            }
            // 응답 순서와 무관하게 리드별 업체·매핑·실제 수신 횟수가 정확해야 한다.
            assertThat(received).containsExactlyInAnyOrderElementsOf(expected);

            mvc.perform(get("/api/leads/inbox").header("Authorization", auth).param("outboundHeld", "true"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.total").value(1))
                    .andExpect(jsonPath("$.items[0].outboundWebhookStatus").value("HELD"));
            mvc.perform(get("/api/leads/inbox").header("Authorization", auth).param("outboundTargetId", b))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.total").value(3))
                    .andExpect(jsonPath("$.items[0].outboundTargetName").value("B"));
            String ack = "/api/leads/" + rows.get(10).getId() + "/webhook-out/ack";
            String inbox = "/api/leads/inbox";
            mvc.perform(get(inbox).header("Authorization", auth).param("outboundFailed", "true"))
                    .andExpect(jsonPath("$.counts.outboundFailed").value(1))
                    .andExpect(jsonPath("$.items[0].id").value(rows.get(10).getId()));
            mvc.perform(post(ack).header("Authorization", other)).andExpect(status().isNotFound());
            mvc.perform(post(ack).header("Authorization", auth)).andExpect(status().isOk())
                    .andExpect(jsonPath("$.outboundWebhookStatus").value("HELD"))
                    .andExpect(jsonPath("$.outboundWebhookResponse").value(rows.get(10).getOutboundWebhookResponse()))
                    .andExpect(jsonPath("$.outboundWebhookAckedAt").isNotEmpty());
            mvc.perform(get(inbox).header("Authorization", auth).param("outboundFailed", "true"))
                    .andExpect(jsonPath("$.total").value(0))
                    .andExpect(jsonPath("$.counts.outboundFailed").value(0));
            mvc.perform(get(inbox).header("Authorization", auth).param("outboundHeld", "true"))
                    .andExpect(jsonPath("$.total").value(1))
                    .andExpect(jsonPath("$.items[0].outboundWebhookAckedAt").isNotEmpty());
            mvc.perform(delete(ack).header("Authorization", auth)).andExpect(status().isOk())
                    .andExpect(jsonPath("$.outboundWebhookAckedAt").doesNotExist());
            mvc.perform(get(inbox).header("Authorization", auth).param("outboundFailed", "true"))
                    .andExpect(jsonPath("$.total").value(1))
                    .andExpect(jsonPath("$.counts.outboundFailed").value(1));
            assertThat(received).containsExactlyInAnyOrderElementsOf(expected);
            String progress = "/api/forms/" + formId + "/outbound-progress";
            String history = "/api/leads/" + rows.get(1).getId() + "/webhook-out/history";
            mvc.perform(get(progress).header("Authorization", auth)).andExpect(status().isOk())
                    .andExpect(jsonPath("$.targets[0].today").value(7))
                    .andExpect(jsonPath("$.targets[0].state").value("DAILY"))
                    .andExpect(jsonPath("$.targets[1].today").value(3))
                    .andExpect(jsonPath("$.targets[1].state").value("DAILY"))
                    .andExpect(jsonPath("$.nextId").doesNotExist());
            mvc.perform(get(history).header("Authorization", auth)).andExpect(status().isOk())
                    .andExpect(jsonPath("$.length()").value(1))
                    .andExpect(jsonPath("$[0].targetId").value(b))
                    .andExpect(jsonPath("$[0].status").value("SUCCESS"));
            mvc.perform(get(progress).header("Authorization", other)).andExpect(status().isNotFound());
            mvc.perform(get(history).header("Authorization", other)).andExpect(status().isNotFound());
        } finally {
            server.stop(0);
        }
    }

    private List<Lead> awaitResults(Long formId) throws InterruptedException {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(30);
        List<Lead> rows;
        do {
            rows = leads.findByFormIdAndDeletedAtIsNullOrderByCreatedAtDesc(formId);
            if (rows.size() == 11 && rows.stream().allMatch(l ->
                    "SUCCESS".equals(l.getOutboundWebhookStatus()) || "HELD".equals(l.getOutboundWebhookStatus()))) {
                break;
            }
            TimeUnit.MILLISECONDS.sleep(150);
        } while (System.nanoTime() < deadline);
        return rows.stream().sorted(Comparator.comparing(Lead::getId)).toList();
    }

    private User user(String name) {
        var user = new User(name + "@test.local", "unused", name, null);
        user.setSubdomain(name);
        return users.save(user);
    }

    private String token(User user) {
        return "Bearer " + jwt.issueAccessToken(user);
    }
}
