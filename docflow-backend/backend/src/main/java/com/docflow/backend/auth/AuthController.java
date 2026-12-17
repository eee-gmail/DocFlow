package com.docflow.backend.auth;

import jakarta.servlet.SessionCookieConfig;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseCookie;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import com.docflow.backend.auth.AccountMapper.User;
import com.docflow.backend.auth.SessionService.ActiveSession;
import com.docflow.backend.auth.SessionService.Login;

import static com.docflow.backend.auth.SessionService.CSRF_HEADER;
import static com.docflow.backend.web.ApiException.REQUEST_ID;

@RestController
@RequestMapping("/api/v1/auth")
class AuthController {

    private final SessionService sessions;

    AuthController(SessionService sessions) {
        this.sessions = sessions;
    }

    @PostMapping("/login")
    ResponseEntity<User> login(@RequestBody Login credentials, HttpServletRequest request, HttpServletResponse response) {
        return userResponse(sessions.login(credentials, request, response.getHeader(REQUEST_ID)));
    }

    @GetMapping("/me")
    ResponseEntity<User> me(HttpServletRequest request) {
        return userResponse(sessions.requireSession(request));
    }

    @PostMapping("/logout")
    ResponseEntity<Void> logout(HttpServletRequest request, HttpServletResponse response) {
        sessions.logout(request, response.getHeader(REQUEST_ID));
        SessionCookieConfig config = request.getServletContext().getSessionCookieConfig();
        ResponseCookie expired = ResponseCookie.from(config.getName(), "")
                .path(config.getPath()).httpOnly(true).sameSite("Lax")
                .secure(config.isSecure() || request.isSecure()).maxAge(0).build();
        return ResponseEntity.noContent().header(HttpHeaders.SET_COOKIE, expired.toString()).build();
    }

    private ResponseEntity<User> userResponse(ActiveSession active) {
        return ResponseEntity.ok().header(CSRF_HEADER, active.csrf()).body(active.user());
    }
}
