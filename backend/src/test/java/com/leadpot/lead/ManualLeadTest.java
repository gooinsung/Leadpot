package com.leadpot.lead;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.time.Instant;
import java.util.List;

import jakarta.persistence.EntityManager;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.annotation.Transactional;

import com.leadpot.auth.User;
import com.leadpot.auth.UserRepository;
import com.leadpot.common.security.JwtService;
import com.leadpot.form.BlockType;
import com.leadpot.form.FormService;
import com.leadpot.form.FormType;
import com.leadpot.form.dto.FormBlockDto;
import com.leadpot.form.dto.FormRequest;

@SpringBootTest
@AutoConfigureMockMvc
@Transactional
class ManualLeadTest {
    @Autowired MockMvc mvc;
    @Autowired UserRepository users;
    @Autowired JwtService jwt;
    @Autowired FormService forms;
    @Autowired LeadRepository leads;
    @Autowired EntityManager em;

    private String token;
    private Long formId;

    @BeforeEach
    void setUp() {
        User owner = new User("manual@test.local", "unused", "마케터", null);
        owner.setSubdomain("manual-test");
        users.save(owner);
        token = jwt.issueAccessToken(owner);
        // 시스템 키와 같은 이름의 필수 문항
        FormBlockDto field = new FormBlockDto(null, null, 0, BlockType.FIELD, "text", null,
                "ip", true, false, null, null, null);
        formId = forms.create(owner.getId(), new FormRequest("수기 등록", null, FormType.BASIC, false,
                null, null, null, null, null, null, null, List.of(field))).id();
    }

    private ResultActions submit(String suffix, String json) throws Exception {
        return mvc.perform(post("/api/leads/manual" + suffix).param("formId", formId.toString())
                .header("Authorization", "Bearer " + token).contentType(MediaType.APPLICATION_JSON).content(json));
    }

    private Lead saved() {
        em.flush();
        em.clear();
        List<Lead> rows = leads.findByFormIdAndDeletedAtIsNullOrderByCreatedAtDesc(formId);
        assertThat(rows).hasSize(1);
        return rows.getFirst();
    }

    @Test
    void storesSystemValuesSeparatelyFromAnswers() throws Exception {
        submit("/with-system-values", """
                {"answers":{"ip":"answer"},"systemValues":{
                  "ip":" 192.0.2.7 ","submittedAt":"2026-02-02T01:02:03",
                  "userAgent":"Mozilla/5.0 (iPhone) Safari","referer":"https://example.org/?q=x"
                }}
                """).andExpect(status().isOk());
        Lead lead = saved();
        assertThat(lead.getAnswers().getFirst().get("value")).isEqualTo("answer");
        assertThat(lead.getSubmitterIp()).isEqualTo("192.0.2.7");
        assertThat(lead.getCreatedAt()).isEqualTo(Instant.parse("2026-02-01T16:02:03Z"));
        assertThat(lead.getUserAgent()).isEqualTo("Mozilla/5.0 (iPhone) Safari");
        assertThat(lead.getDevice()).isEqualTo("MOBILE");
        assertThat(lead.getOs()).isEqualTo("iOS");
        assertThat(lead.getBrowser()).isEqualTo("Safari");
        assertThat(lead.getReferer()).isEqualTo("https://example.org/?q=x");
        assertThat(lead.getGroupTag()).isEqualTo("manual");
        assertThat(lead.isPhoneVerified()).isFalse();
        assertThat(lead.getOutboundWebhookStatus()).isNull();
    }

    @Test
    void partialSystemValuesKeepDefaults() throws Exception {
        Instant before = Instant.now().minusSeconds(1);
        submit("/with-system-values", """
                {"answers":{"ip":"answer"},"systemValues":{"ip":"2001:db8::1","userAgent":" ","submittedAt":""}}
                """).andExpect(status().isOk());
        Lead lead = saved();
        assertThat(lead.getSubmitterIp()).isEqualTo("2001:db8::1");
        assertThat(lead.getDevice()).isNull();
        assertThat(lead.getCreatedAt()).isBetween(before, Instant.now());
    }

    @Test
    void legacyRequestKeepsDefaults() throws Exception {
        submit("", """
                {"ip":"answer"}
                """).andExpect(status().isOk());
        Lead lead = saved();
        assertThat(lead.getSubmitterIp()).isNull();
        assertThat(lead.getCreatedAt()).isNotNull();
    }

    @ParameterizedTest
    @ValueSource(strings = {"\"ip\":\"1.2\"", "\"ip\":\"192.0.2.1/24\"", "\"ip\":\"999.0.0.1\"",
            "\"referer\":\"javascript:alert(1)\"", "\"submittedAt\":\"2026-02-30T10:20\"",
            "\"userAgent\":\"a\\nb\""})
    void rejectsInvalidValues(String field) throws Exception {
        submit("/with-system-values", "{\"answers\":{\"ip\":\"answer\"},\"systemValues\":{" + field + "}}")
                .andExpect(status().isBadRequest());
        assertThat(leads.findByFormIdAndDeletedAtIsNullOrderByCreatedAtDesc(formId)).isEmpty();
    }

    @Test
    void cannotRegisterForAnotherOwner() throws Exception {
        User other = new User("other@test.local", "unused", "다른 사용자", null);
        other.setSubdomain("manual-other");
        token = jwt.issueAccessToken(users.save(other));
        submit("/with-system-values", """
                {"answers":{"ip":"answer"},"systemValues":{"ip":"192.0.2.1"}}
                """).andExpect(status().isNotFound());
    }
}
