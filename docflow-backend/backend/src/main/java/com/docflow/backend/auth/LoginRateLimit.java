package com.docflow.backend.auth;

import java.time.Instant;
import java.util.HashMap;
import java.util.Map;

import org.springframework.stereotype.Component;

import com.docflow.backend.web.ApiException;

@Component
class LoginRateLimit {

    private final Map<String, Integer> attemptsByPeer = new HashMap<>();
    private long resetAt;
    private int totalAttempts;

    synchronized void check(String peer) {
        long now = Instant.now().getEpochSecond();
        if (now >= resetAt) {
            attemptsByPeer.clear();
            totalAttempts = 0;
            resetAt = now + 60;
        }
        int attempts = attemptsByPeer.getOrDefault(peer, 0);
        if (attempts >= 30 || totalAttempts >= 120) {
            throw new ApiException(ApiException.Error.RATE_LIMITED, (int) (resetAt - now));
        }
        attemptsByPeer.put(peer, attempts + 1);
        totalAttempts++;
    }
}
