package com.leadpot.lead;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Instant;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;

import com.leadpot.common.error.InvalidSubmissionException;
import com.leadpot.form.BlockType;
import com.leadpot.form.Form;
import com.leadpot.form.FormBlock;
import com.leadpot.form.FormType;
import com.leadpot.form.dto.FormBlockDto;
import com.leadpot.lead.dto.LeadTransferRequest;

class TransferAnswersTest {
    private FormBlock field(String type, boolean required, Map<String, Object> options) {
        return new FormBlockDto(null, null, 0, BlockType.FIELD, type, null, "항목", required, false,
                null, options, null).toEntity();
    }

    @Test
    void preservesComponentValuesOnlyForUnchangedMappedAddressesAndSeparatesDuplicateLabels() {
        var form = new Form(1L, "이사", FormType.BASIC);
        var first = field("address_detail", true, null);
        var second = field("address_detail", true, null);
        ReflectionTestUtils.setField(first, "id", 101L);
        ReflectionTestUtils.setField(second, "id", 102L);
        form.addBlocks(List.of(first, second));
        var source = new Lead();
        var parts = Map.of("zip", "12345");
        source.setAnswers(List.of(Map.of("label", "현 주소", "value", "원본 주소 101호", "address", "원본 주소",
                "addressDetail", "101호", "addressParts", parts, "varKey", "f8")));
        var request = new LeadTransferRequest(12L, Instant.now(),
                Map.of("101", "원본 주소 101호", "102", "새 주소"), Map.of("101", 0, "102", 0), false);
        var result = TransferAnswers.build(source, form, request);
        assertThat(result.getFirst()).containsEntry("addressParts", parts).containsEntry("addressDetail", "101호")
                .containsEntry("varKey", "f1");
        assertThat(result.getLast()).doesNotContainKeys("address", "addressDetail", "addressParts")
                .containsEntry("varKey", "f2").containsEntry("value", "새 주소");
    }

    @Test
    void filtersBlockedCardsAndUsesSavedChoiceValues() {
        var step = new FormBlockDto(null, 1, 0, BlockType.CHOICE, null, "f1", null, false, false,
                null, null, Map.of("question", "지역", "options", List.of(
                    Map.of("label", "서울", "saveAs", "SEL"),
                    Map.of("label", "기타", "blockMessage", "대상 아님")))).toEntity();
        assertThat(TransferAnswers.answer(step, "SEL")).containsEntry("value", "SEL");
        assertThatThrownBy(() -> TransferAnswers.answer(step, "기타")).isInstanceOf(InvalidSubmissionException.class);
        assertThatThrownBy(() -> TransferAnswers.answer(step, "서울")).isInstanceOf(InvalidSubmissionException.class);
    }

    @Test
    void multiOptionContainingCommaAndRadioRowMappingsKeepCanonicalOrder() {
        var options = Map.<String, Object>of("choices", List.of("예", "아니오"),
                "saveValues", List.of("예, 희망", "아니오"), "rows", List.of("청소", "인터넷"));
        var multi = field("checkbox", false, options);
        assertThat(TransferAnswers.answer(multi, "예, 희망, 아니오")).containsEntry("value", "예, 희망, 아니오");
        assertThatThrownBy(() -> TransferAnswers.answer(multi, "예, 아니오")).isInstanceOf(InvalidSubmissionException.class);

        var group = field("radio_group", true, options);
        assertThat(TransferAnswers.answer(group, "청소: 아니오 / 인터넷: 예, 희망"))
                .containsEntry("groupAnswers", List.of("아니오", "예, 희망"));
        assertThatThrownBy(() -> TransferAnswers.answer(group, "인터넷: 아니오"))
                .isInstanceOf(InvalidSubmissionException.class);
        assertThat(TransferAnswers.answer(field("radio_group", false, options), "인터넷: 아니오"))
                .containsEntry("groupAnswers", List.of("", "아니오"));
    }

    @Test
    void boundsAndEmptySubmissionAreEnforced() {
        var number = field("number", true, Map.of("minNumber", 10, "maxNumber", "20"));
        assertThatThrownBy(() -> TransferAnswers.answer(number, "21")).isInstanceOf(InvalidSubmissionException.class);
        var date = field("date", false, Map.of("maxDate", "2026-02-28"));
        assertThatThrownBy(() -> TransferAnswers.answer(date, "2026-02-29")).isInstanceOf(InvalidSubmissionException.class);
        assertThatThrownBy(() -> TransferAnswers.answer(date, "2026-03-01")).isInstanceOf(InvalidSubmissionException.class);
        var form = new Form(1L, "상담", FormType.BASIC);
        ReflectionTestUtils.setField(date, "id", 4L);
        form.addBlocks(List.of(date));
        var empty = new LeadTransferRequest(1L, Instant.now(), Map.of(), null, null);
        assertThatThrownBy(() -> TransferAnswers.build(new Lead(), form, empty)).isInstanceOf(InvalidSubmissionException.class);
    }
}
