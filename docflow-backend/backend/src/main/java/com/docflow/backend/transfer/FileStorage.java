package com.docflow.backend.transfer;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.List;
import java.util.UUID;
import java.util.zip.ZipException;
import java.util.zip.ZipFile;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import com.docflow.backend.web.ApiException;

import static com.docflow.backend.web.ApiException.Error.*;
import static java.nio.file.StandardCopyOption.ATOMIC_MOVE;

@Component
class FileStorage {

    static final String DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    private static final Logger log = LoggerFactory.getLogger(FileStorage.class);
    private final Path root;

    FileStorage(@Value("${docflow.storage-root}") Path root) throws IOException {
        this.root = root.toAbsolutePath().normalize();
        Files.createDirectories(this.root.resolve("staging"));
        Files.createDirectories(this.root.resolve("objects"));
        Files.createDirectories(this.root.resolve("archives"));
    }

    String receive(InputStream input, long expected, String sha256) throws IOException {
        String key = "staging/" + UUID.randomUUID() + ".part";
        Path path = Files.createFile(resolve(key));
        try {
            Digest digest = new Digest();
            try (OutputStream output = Files.newOutputStream(path)) {
                digest.copy(input, output, expected);
            }
            if (digest.size != expected) {
                throw new ApiException(INVALID_CHUNK);
            }
            if (!digest.hex().equals(sha256)) {
                throw new ApiException(HASH_MISMATCH);
            }
            return key;
        } catch (IOException | RuntimeException failure) {
            discard(key);
            throw failure;
        }
    }

    String assemble(List<String> chunks, long expected, String sha256) throws IOException {
        String id = UUID.randomUUID().toString();
        String temporary = "staging/" + id + ".merge";
        String object = "objects/" + id;
        Path source = Files.createFile(resolve(temporary));
        try {
            Digest digest = new Digest();
            try (OutputStream output = Files.newOutputStream(source)) {
                for (String key : chunks) {
                    try (InputStream input = Files.newInputStream(resolve(key))) {
                        digest.copy(input, output, expected);
                    }
                }
            }
            if (digest.size != expected || !digest.hex().equals(sha256)) {
                throw new ApiException(HASH_MISMATCH);
            }
            Files.move(source, resolve(object), ATOMIC_MOVE);
            return object;
        } finally {
            discard(temporary);
        }
    }

    Path resolve(String key) {
        Path path = root.resolve(key).normalize();
        if (!path.startsWith(root)) {
            throw new IllegalArgumentException("Invalid object key");
        }
        return path;
    }

    boolean hasLength(String key, long expected) {
        try {
            return Files.isRegularFile(resolve(key)) && Files.size(resolve(key)) == expected;
        } catch (IOException failure) {
            return false;
        }
    }

    boolean matches(String key, long expected, String sha256) throws IOException {
        return writeVerified(key, expected, sha256, OutputStream.nullOutputStream());
    }

    boolean writeVerified(String key, long expected, String sha256, OutputStream output) throws IOException {
        Digest digest = new Digest();
        try (InputStream input = Files.newInputStream(resolve(key))) {
            digest.copy(input, output, expected);
        } catch (ApiException invalidLength) {
            return false;
        }
        return digest.size == expected && digest.hex().equals(sha256);
    }

    String previewType(String key) throws IOException {
        try (InputStream input = Files.newInputStream(resolve(key))) {
            byte[] header = input.readNBytes(8);
            if (startsWith(header, 0x25, 0x50, 0x44, 0x46, 0x2d)) {
                return "application/pdf";
            }
            if (startsWith(header, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) {
                return "image/png";
            }
            if (startsWith(header, 0xff, 0xd8, 0xff)) {
                return "image/jpeg";
            }
            return null;
        }
    }

    private static boolean startsWith(byte[] bytes, int... signature) {
        if (bytes.length < signature.length) {
            return false;
        }
        for (int i = 0; i < signature.length; i++) {
            if (Byte.toUnsignedInt(bytes[i]) != signature[i]) {
                return false;
            }
        }
        return true;
    }

    String mediaType(String key, String name) throws IOException {
        String preview = previewType(key);
        if (preview != null) {
            return preview;
        }
        if (name.toLowerCase(java.util.Locale.ROOT).endsWith(".docx")) {
            try (ZipFile zip = new ZipFile(resolve(key).toFile())) {
                if (zip.getEntry("[Content_Types].xml") != null && zip.getEntry("word/document.xml") != null) {
                    return DOCX;
                }
            } catch (ZipException ignored) {
                // An extension alone does not identify a Word document.
            }
        }
        return "application/octet-stream";
    }

    void discard(String key) {
        try {
            Files.deleteIfExists(resolve(key));
        } catch (IOException ex) {
            log.warn("Could not remove temporary storage object {}", key, ex);
        }
    }

    static String sha256(byte[] value) {
        return HexFormat.of().formatHex(newDigest().digest(value));
    }

    private static MessageDigest newDigest() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException(ex);
        }
    }

    private static final class Digest {
        private final MessageDigest digest = newDigest();
        private final byte[] buffer = new byte[64 * 1024];
        private long size;

        void copy(InputStream input, OutputStream output, long limit) throws IOException {
            int read;
            while ((read = input.read(buffer)) != -1) {
                size += read;
                if (size > limit) {
                    throw new ApiException(INVALID_CHUNK);
                }
                digest.update(buffer, 0, read);
                output.write(buffer, 0, read);
            }
        }

        String hex() {
            return HexFormat.of().formatHex(digest.digest());
        }
    }
}
