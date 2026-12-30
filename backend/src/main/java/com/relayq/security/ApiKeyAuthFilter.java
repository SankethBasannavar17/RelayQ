package com.relayq.security;

import com.relayq.config.RelayqProperties;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.MDC;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.List;
import java.util.UUID;

/**
 * Constant-time X-API-Key authentication filter + correlation requestId MDC propagation.
 */
public class ApiKeyAuthFilter extends OncePerRequestFilter {

    private final RelayqProperties properties;

    public ApiKeyAuthFilter(RelayqProperties properties) {
        this.properties = properties;
    }

    @Override
    protected void doFilterInternal(
            HttpServletRequest request,
            HttpServletResponse response,
            FilterChain filterChain
    ) throws ServletException, IOException {
        String incomingReqId = request.getHeader("X-Request-Id");
        String requestId = (incomingReqId != null && !incomingReqId.isBlank())
                ? incomingReqId.trim()
                : UUID.randomUUID().toString();
        response.setHeader("X-Request-Id", requestId);

        try (var ignored = MDC.putCloseable("requestId", requestId)) {
            String presented = request.getHeader("X-API-Key");
            String expected = properties.security().apiKey();

            if (presented != null && expected != null && !expected.isBlank()) {
                byte[] a = presented.getBytes(StandardCharsets.UTF_8);
                byte[] b = expected.getBytes(StandardCharsets.UTF_8);
                if (MessageDigest.isEqual(a, b)) {
                    var auth = new UsernamePasswordAuthenticationToken(
                            "api-client",
                            null,
                            List.of(new SimpleGrantedAuthority("ROLE_API"))
                    );
                    SecurityContextHolder.getContext().setAuthentication(auth);
                }
            }
            filterChain.doFilter(request, response);
        }
    }
}
