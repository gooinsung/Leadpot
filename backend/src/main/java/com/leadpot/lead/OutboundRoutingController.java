package com.leadpot.lead;

import java.util.List;

import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.*;

import com.leadpot.lead.dto.LeadResponse;

@RestController
@RequestMapping("/api")
public class OutboundRoutingController {
    private final OutboundRouter router;

    OutboundRoutingController(OutboundRouter router) { this.router = router; }

    @GetMapping("/forms/{formId}/outbound-progress")
    public OutboundProgress progress(@AuthenticationPrincipal Jwt jwt, @PathVariable Long formId) {
        return router.progress(Long.valueOf(jwt.getSubject()), formId);
    }

    @PostMapping("/forms/{formId}/outbound-progress/{id}/resume")
    public OutboundProgress resume(@AuthenticationPrincipal Jwt jwt, @PathVariable Long formId, @PathVariable String id) {
        return router.resume(Long.valueOf(jwt.getSubject()), formId, id);
    }

    @GetMapping("/leads/{id}/webhook-out/history")
    public List<OutboundRouter.History> history(@AuthenticationPrincipal Jwt jwt, @PathVariable Long id) {
        return router.history(Long.valueOf(jwt.getSubject()), id);
    }

    @PostMapping("/leads/{id}/webhook-out/resolve")
    public LeadResponse resolve(@AuthenticationPrincipal Jwt jwt, @PathVariable Long id, @RequestParam boolean success) {
        return router.resolve(Long.valueOf(jwt.getSubject()), id, success);
    }
}
