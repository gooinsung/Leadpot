package com.leadpot.landing;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import java.util.List;
import java.util.Map;
import java.util.Optional;

import org.junit.jupiter.api.Test;

import com.leadpot.auth.UserRepository;
import com.leadpot.folder.FolderRepository;
import com.leadpot.form.FormRepository;
import com.leadpot.ipblock.SiteIpBlockService;
import com.leadpot.lead.LeadRepository;

class LandingVisibilityTest {
    @Test
    void hiddenBlocksRemainEditableButAreExcludedFromRenderingAndLiveData() {
        var pages = mock(LandingPageRepository.class);
        var forms = mock(FormRepository.class);
        var leads = mock(LeadRepository.class);
        var service = new LandingService(pages, forms, mock(UserRepository.class), leads,
                mock(SiteIpBlockService.class), mock(FolderRepository.class));
        var page = new LandingPage(7L, "랜딩", "test");
        List<Map<String, Object>> blocks = List.of(
                Map.of("type", "TEXT", "text", "기존"),
                Map.of("type", "FORM", "formId", 12L, "hidden", true),
                Map.of("type", "HTML", "html", "<script></script>", "hidden", true),
                Map.of("type", "EMBED", "hidden", true),
                Map.of("type", "IMAGE", "hidden", false));
        page.setContent(blocks);
        when(pages.findBySlugAndOwnerId("test", 7L)).thenReturn(Optional.of(page));
        when(pages.findById(1L)).thenReturn(Optional.of(page));

        assertEquals(List.of(blocks.get(0), blocks.get(4)), service.getPreview(7L, "test").content());
        service.live(1L);
        verifyNoInteractions(forms, leads);
        assertEquals(blocks, page.getContent());
    }
}
