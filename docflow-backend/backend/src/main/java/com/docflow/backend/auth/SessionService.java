package com.docflow.backend.auth;

import java.net.URI;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpSession;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpHeaders;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.stereotype.Service;

import com.docflow.backend.auth.AccountMapper.Account;
import com.docflow.backend.auth.AccountMapper.User;
import com.docflow.backend.web.ApiException;

import static java.nio.charset.StandardCharsets.UTF_8;
import static com.docflow.backend.web.ApiException.Error.*;

@Service
public class SessionService {

    private static final String SESSION_AUTH = SessionService.class.getName() + ".auth";
    static final String CSRF_HEADER = "X-CSRF-Token";

    private final AccountMapper accounts;
    private final LoginRateLimit rateLimit;
    private final URI publicOrigin;
    private final BCryptPasswordEncoder passwords = new BCryptPasswordEncoder();
    private final String dummyHash = passwords.encode("unused-account");
    private final SecureRandom random = new SecureRandom();

    SessionService(AccountMapper accounts, LoginRateLimit rateLimit,
                   @Value("${docflow.public-origin}") String publicOrigin) {
        this.accounts = accounts;
        this.rateLimit = rateLimit;
        this.publicOrigin = publicOrigin.isBlank() ? null : parseOrigin(publicOrigin);
        if (!publicOrigin.isBlank() && this.publicOrigin == null) {
            throw new IllegalArgumentException("Invalid DOCFLOW_PUBLIC_ORIGIN");
        }
    }

    ActiveSession login(Login credentials, HttpServletRequest request, String requestId) {
        requireSameOrigin(request);
        if (credentials == null || credentials.username() == null || credentials.username().isBlank()
                || credentials.username().length() > 100 || credentials.password() == null
                || credentials.password().isEmpty() || credentials.password().getBytes(UTF_8).length > 72
                || credentials.password().indexOf('\0') >= 0) {
            throw new ApiException(INVALID_ARGUMENT);
        }

        rateLimit.check(request.getRemoteAddr());
        Account account = accounts.findByUsername(credentials.username());
        String hash = account == null ? dummyHash : account.passwordHash();
        if (!passwords.matches(credentials.password(), hash) || account == null) {
            throw new ApiException(INVALID_CREDENTIALS);
        }
        User user = account.user();
        accounts.recordSessionAction(user, "LOGIN", request.getRemoteAddr(), requestId);

        HttpSession previous = request.getSession(false);
        if (previous != null) {
            previous.invalidate();
        }
        byte[] secret = new byte[32];
        random.nextBytes(secret);
        String csrf = Base64.getUrlEncoder().withoutPadding().encodeToString(secret);
        request.getSession(true).setAttribute(SESSION_AUTH, new SessionAuth(account.id(), csrf));
        return new ActiveSession(user, csrf);
    }

    ActiveSession requireSession(HttpServletRequest request) {
        HttpSession session = request.getSession(false);
        if (session == null || !(session.getAttribute(SESSION_AUTH) instanceof SessionAuth auth)) {
            throw new ApiException(SESSION_EXPIRED);
        }
        User user = accounts.findById(auth.accountId());
        if (user == null) {
            session.invalidate();
            throw new ApiException(SESSION_EXPIRED);
        }
        return new ActiveSession(user, auth.csrf());
    }

    public User requireUser(HttpServletRequest request) {
        return requireSession(request).user();
    }

    void logout(HttpServletRequest request, String requestId) {
        User user = requireWriteUser(request);
        accounts.recordSessionAction(user, "LOGOUT", request.getRemoteAddr(), requestId);
        request.getSession(false).invalidate();
    }

    public User requireWriteUser(HttpServletRequest request) {
        ActiveSession active = requireSession(request);
        String supplied = request.getHeader(CSRF_HEADER);
        if (supplied == null || !MessageDigest.isEqual(
                active.csrf().getBytes(StandardCharsets.US_ASCII), supplied.getBytes(UTF_8))) {
            throw new ApiException(CSRF_INVALID);
        }
        return active.user();
    }

    private void requireSameOrigin(HttpServletRequest request) {
        URI actual = parseOrigin(request.getHeader(HttpHeaders.ORIGIN));
        if (actual != null && publicOrigin != null
                && actual.getScheme().equalsIgnoreCase(publicOrigin.getScheme())
                && actual.getHost().equalsIgnoreCase(publicOrigin.getHost()) && port(actual) == port(publicOrigin)) {
            return;
        }
        if (actual != null && publicOrigin == null
                && actual.getScheme().equalsIgnoreCase(request.getScheme())
                && actual.getHost().equalsIgnoreCase(request.getServerName()) && port(actual) == request.getServerPort()) {
            return;
        }
        throw new ApiException(CSRF_INVALID);
    }

    private static URI parseOrigin(String value) {
        if (value == null) {
            return null;
        }
        try {
            URI uri = new URI(value);
            if (!("http".equalsIgnoreCase(uri.getScheme()) || "https".equalsIgnoreCase(uri.getScheme()))
                    || uri.getHost() == null || !uri.getRawPath().isEmpty() || uri.getRawUserInfo() != null
                    || uri.getRawQuery() != null || uri.getRawFragment() != null) {
                return null;
            }
            return uri;
        } catch (URISyntaxException invalidUri) {
            return null;
        }
    }

    private static int port(URI origin) {
        return origin.getPort() == -1 ? ("https".equalsIgnoreCase(origin.getScheme()) ? 443 : 80) : origin.getPort();
    }

    public record Login(String username, String password) {}

    record ActiveSession(User user, String csrf) {}

    private record SessionAuth(String accountId, String csrf) implements java.io.Serializable {}
}
