package com.leadpot.lead;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.net.InetSocketAddress;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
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
import com.leadpot.form.Form;
import com.leadpot.form.FormRepository;
import com.leadpot.form.FormType;
import com.sun.net.httpserver.HttpServer;

/** 별도 테스트 DB에 예약을 커밋하고 실제 스케줄러가 로컬 수신처로 전달하는지 확인한다. */
@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:schedule;DB_CLOSE_DELAY=-1;MODE=PostgreSQL")
@AutoConfigureMockMvc
class OutboundScheduleFlowTest {
    @Autowired MockMvc mvc;
    @Autowired JwtService jwt;
    @Autowired UserRepository users;
    @Autowired FormRepository forms;
    @Autowired LeadRepository leads;
    @Autowired LeadNoteRepository notes;

    @Test
    void scheduledDeliveryAfterCommit() throws Exception {
        var requests = new CopyOnWriteArrayList<String>();
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", ex -> {
            requests.add(ex.getRequestURI().getQuery());
            ex.sendResponseHeaders(200, -1);
            ex.close();
        });
        server.start();
        try {
            User user = new User("schedule@test.local", "unused", "예약", null);
            user.setSubdomain("schedule-test");
            users.save(user);
            String auth = "Bearer " + jwt.issueAccessToken(user);
            Form form = new Form(user.getId(), "예약", FormType.BASIC);
            form.setSettingsConfig(Map.of("outboundWebhookEnabled", true, "outboundWebhookUrl",
                    "http://127.0.0.1:" + server.getAddress().getPort(), "outboundWebhookParams",
                    List.of(Map.of("source", "builtin", "name", "at", "value", "submittedAt"))));
            forms.save(form);
            Lead l = new Lead();
            l.setFormId(form.getId());
            l.setAnswers(List.of());
            l.setOutboundWebhookResult("FAILED", 400, "error", Instant.now());
            leads.save(l);
            String url = "/api/leads/" + l.getId() + "/webhook-out/schedule";
            Instant later = Instant.now().plusSeconds(300);
            mvc.perform(post("/api/leads/webhook-out/schedule-random").param("formId", form.getId().toString())
                    .header("Authorization", auth).contentType(MediaType.APPLICATION_JSON)
                    .content("""
                            {"ids":[%d],"start":"%s","end":"%s"}
                            """.formatted(l.getId(), later, later.plusSeconds(300)))).andExpect(status().isOk());
            mvc.perform(delete(url).header("Authorization", auth)).andExpect(status().isOk());
            Instant at = Instant.now().plusSeconds(2).truncatedTo(ChronoUnit.SECONDS);
            mvc.perform(put(url).header("Authorization", auth).param("at", at.toString())).andExpect(status().isOk());
            for (int i = 0; i < 100 && leads.findById(l.getId()).orElseThrow().getOutboundScheduledAt() != null; i++) {
                TimeUnit.MILLISECONDS.sleep(150);
            }
            Lead sent = leads.findById(l.getId()).orElseThrow();
            assertThat(sent.getOutboundScheduledAt()).isNull();
            assertThat(sent.getOutboundWebhookStatus()).isEqualTo("SUCCESS");
            assertThat(sent.getCreatedAt()).isEqualTo(at);
            assertThat(requests).containsExactly("at=" + at);
            assertThat(notes.findByLeadIdOrderByCreatedAtAsc(l.getId())).hasSize(1);
        } finally {
            server.stop(0);
        }
    }
}
