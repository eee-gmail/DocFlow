package com.docflow.backend.web;

import java.io.IOException;
import java.util.UUID;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Bean;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.filter.OncePerRequestFilter;

import static com.docflow.backend.web.ApiException.REQUEST_ID;

@RestControllerAdvice
public class ApiResponses {

    private static final Logger log = LoggerFactory.getLogger(ApiResponses.class);

    @Bean
    static OncePerRequestFilter apiRequestHeaders() {
        return new OncePerRequestFilter() {
            @Override
            protected boolean shouldNotFilter(HttpServletRequest request) {
                return !request.getRequestURI().startsWith("/api/v1/");
            }

            @Override
            protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response,
                                            FilterChain chain) throws ServletException, IOException {
                response.setHeader(REQUEST_ID, UUID.randomUUID().toString());
                response.setHeader(HttpHeaders.CACHE_CONTROL, "private, no-store");
                chain.doFilter(request, response);
            }
        };
    }

    @ExceptionHandler(ApiException.class)
    ResponseEntity<ErrorBody> apiError(ApiException failure, HttpServletResponse response) {
        var builder = ResponseEntity.status(failure.error.status);
        if (failure.retryAfter != null) {
            builder.header(HttpHeaders.RETRY_AFTER, failure.retryAfter.toString());
        }
        return builder.body(new ErrorBody(failure.error.name(), failure.error.message, response.getHeader(REQUEST_ID),
                failure.details));
    }

    @ExceptionHandler({org.springframework.web.method.annotation.MethodArgumentTypeMismatchException.class,
            org.springframework.web.bind.MissingServletRequestParameterException.class})
    ResponseEntity<ErrorBody> invalidParameter(HttpServletResponse response) {
        return apiError(new ApiException(ApiException.Error.INVALID_ARGUMENT), response);
    }

    @ExceptionHandler(HttpMessageNotReadableException.class)
    ResponseEntity<ErrorBody> invalidBody(HttpServletResponse response) {
        return apiError(new ApiException(ApiException.Error.INVALID_ARGUMENT), response);
    }

    @ExceptionHandler(org.springframework.dao.DataAccessException.class)
    ResponseEntity<ErrorBody> databaseError(Exception failure, HttpServletResponse response) {
        log.error("Database request failed, requestId={}", response.getHeader(REQUEST_ID), failure);
        return apiError(new ApiException(ApiException.Error.INTERNAL_ERROR), response);
    }

    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    record ErrorBody(String code, String message, String requestId, java.util.List<ApiException.FileError> details) {}
}
