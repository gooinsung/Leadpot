package com.leadpot.lead;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.transaction.annotation.Transactional;

import com.leadpot.auth.User;
import com.leadpot.auth.UserRepository;
import com.leadpot.common.error.InvalidSubmissionException;
import com.leadpot.common.error.NotFoundException;
import com.leadpot.form.BlockType;
import com.leadpot.form.FormService;
import com.leadpot.form.FormType;
import com.leadpot.form.dto.FormBlockDto;
import com.leadpot.form.dto.FormRequest;
import com.leadpot.form.dto.FormResponse;
import com.leadpot.lead.dto.LeadResponse;

/** 리드 답변 수정(2026-12-08) — 형식 검사·자동 이력·휴대폰 인증 해제·계산 결과 보호·소유권. */
@SpringBootTest
@Transactional
class LeadEditTest {

    @Autowired
    private LeadService leadService;
    @Autowired
    private FormService formService;
    @Autowired
    private UserRepository userRepository;
    @Autowired
    private LeadRepository leadRepository;
    @Autowired
    private LeadNoteRepository noteRepository;
    @Autowired
    private PasswordEncoder passwordEncoder;

    private Long ownerId;
    private FormResponse form;
    private Lead lead;

    @BeforeEach
    void setUp() {
        ownerId = userRepository.save(marketer("edit-m@test.local", "edit-m")).getId();
        FormBlockDto name = new FormBlockDto(null, null, 0, BlockType.FIELD, "text", null,
                "이름", true, false, null, null, null);
        FormBlockDto phone = new FormBlockDto(null, null, 1, BlockType.FIELD, "tel", null,
                "연락처", true, false, null, null, null);
        FormBlockDto pick = new FormBlockDto(null, null, 2, BlockType.FIELD, "select", null,
                "희망 상담", false, false, null, Map.of("choices", List.of("전화", "방문")), null);
        form = formService.create(ownerId, new FormRequest("수정 폼", null, FormType.BASIC, false,
                null, null, null, null, null, null, null, List.of(name, phone, pick)));

        lead = new Lead();
        lead.setFormId(form.id());
        lead.setPhoneVerified(true);
        lead.setAnswers(new ArrayList<>(List.of(
                answer("이름", "text", "홍길동"),
                answer("연락처", "tel", "01012345678"),
                answer("희망 상담", "select", "전화"),
                answer("예상 탕감액", "calc", "3,000만원"))));
        lead = leadRepository.save(lead);
    }

    @Test
    @DisplayName("이름·연락처·선택 항목을 고치면 값이 바뀌고 이력에 '전 → 후'가 남는다")
    void editsValuesAndRecordsHistory() {
        LeadResponse res = leadService.updateAnswers(ownerId, lead.getId(),
                Map.of("이름", "김철수", "연락처", "010-9999-8888", "희망 상담", "방문"));

        assertThat(res.answers()).anySatisfy(a -> {
            assertThat(a.get("label")).isEqualTo("이름");
            assertThat(a.get("value")).isEqualTo("김철수");
        });
        assertThat(res.answers()).anySatisfy(a -> {
            assertThat(a.get("label")).isEqualTo("희망 상담");
            assertThat(a.get("value")).isEqualTo("방문");
        });
        Lead saved = leadRepository.findById(lead.getId()).orElseThrow();
        assertThat(saved.isPhoneVerified()).isFalse(); // 번호가 바뀌면 인증 표시 해제
        List<LeadNote> notes = noteRepository.findByLeadIdOrderByCreatedAtAsc(lead.getId());
        assertThat(notes).hasSize(1);
        assertThat(notes.get(0).getKind()).isEqualTo(LeadNote.KIND_SYSTEM);
        assertThat(notes.get(0).getVisibility()).isEqualTo(LeadNote.VISIBILITY_MARKETER_ONLY);
        assertThat(notes.get(0).getBody())
                .contains("이름: 홍길동 → 김철수")
                .contains("연락처: 01012345678 → 010-9999-8888")
                .contains("희망 상담: 전화 → 방문");
    }

    @Test
    @DisplayName("값이 그대로면 이력을 남기지 않고 휴대폰 인증도 유지된다")
    void noChangeNoHistory() {
        leadService.updateAnswers(ownerId, lead.getId(),
                Map.of("이름", "홍길동", "연락처", "01012345678", "희망 상담", "전화"));
        assertThat(noteRepository.findByLeadIdOrderByCreatedAtAsc(lead.getId())).isEmpty();
        assertThat(leadRepository.findById(lead.getId()).orElseThrow().isPhoneVerified()).isTrue();
    }

    @Test
    @DisplayName("연락처 형식이 틀리거나 필수 항목을 비우면 거절한다")
    void rejectsInvalid() {
        assertThatThrownBy(() -> leadService.updateAnswers(ownerId, lead.getId(), Map.of("연락처", "abc")))
                .isInstanceOf(InvalidSubmissionException.class);
        assertThatThrownBy(() -> leadService.updateAnswers(ownerId, lead.getId(), Map.of("이름", " ")))
                .isInstanceOf(InvalidSubmissionException.class);
    }

    @Test
    @DisplayName("계산기 결과는 보내도 바뀌지 않는다")
    void calcUntouched() {
        LeadResponse res = leadService.updateAnswers(ownerId, lead.getId(), Map.of("예상 탕감액", "1억"));
        assertThat(res.answers()).anySatisfy(a -> {
            assertThat(a.get("label")).isEqualTo("예상 탕감액");
            assertThat(a.get("value")).isEqualTo("3,000만원");
        });
    }

    @Test
    @DisplayName("폼에서 지워진 항목도 리드에 남아 있으면 고칠 수 있다")
    void editsRemovedField() {
        Lead l = leadRepository.findById(lead.getId()).orElseThrow();
        List<Map<String, Object>> a = new ArrayList<>(l.getAnswers());
        a.add(answer("옛 질문", "text", "옛 답"));
        l.setAnswers(a);
        leadService.updateAnswers(ownerId, lead.getId(), Map.of("옛 질문", "새 답"));
        assertThat(leadRepository.findById(lead.getId()).orElseThrow().getAnswers()).anySatisfy(x -> {
            assertThat(x.get("label")).isEqualTo("옛 질문");
            assertThat(x.get("value")).isEqualTo("새 답");
        });
    }

    @Test
    @DisplayName("남의 리드는 수정할 수 없다")
    void foreignLeadNotFound() {
        Long other = userRepository.save(marketer("edit-m2@test.local", "edit-m2")).getId();
        assertThatThrownBy(() -> leadService.updateAnswers(other, lead.getId(), Map.of("이름", "침입자")))
                .isInstanceOf(NotFoundException.class);
    }

    @Test
    @DisplayName("휴지통의 리드는 수정할 수 없다")
    void trashedRejected() {
        leadService.softDelete(ownerId, lead.getId());
        assertThatThrownBy(() -> leadService.updateAnswers(ownerId, lead.getId(), Map.of("이름", "김철수")))
                .isInstanceOf(InvalidSubmissionException.class);
    }

    private static Map<String, Object> answer(String label, String type, String value) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("label", label);
        m.put("fieldType", type);
        m.put("value", value);
        return m;
    }

    private User marketer(String email, String sub) {
        User u = new User(email, passwordEncoder.encode("pw12345678"), "마케터", null);
        u.setSubdomain(sub);
        return u;
    }
}
