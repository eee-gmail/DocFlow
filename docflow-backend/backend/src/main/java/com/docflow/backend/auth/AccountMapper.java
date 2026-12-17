package com.docflow.backend.auth;

import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

@Mapper
public interface AccountMapper {

    String USER_FIELDS = "SELECT u.id, u.username, u.display_name, u.role, u.organization_id";
    String ACTIVE_ACCOUNT = """

            FROM app_user u
            JOIN organization o ON o.id = u.organization_id
            WHERE u.enabled = TRUE
              AND ((u.role = 'EXTERNAL' AND o.kind = 'SPONSOR')
                 OR (u.role = 'INTERNAL' AND o.kind = 'INTERNAL'))
            """;

    @Select(USER_FIELDS + ", u.password_hash" + ACTIVE_ACCOUNT + " AND u.username = #{username}")
    Account findByUsername(String username);

    @Select(USER_FIELDS + ACTIVE_ACCOUNT + " AND u.id = #{id}")
    User findById(String id);

    @Insert("""
            INSERT INTO audit_log
                (actor_id, actor_name, actor_role, organization_id, action, result, ip, request_id)
            VALUES (#{account.id}, #{account.displayName}, #{account.role}, #{account.organizationId},
                    #{action}, 'SUCCESS', #{ip}, #{requestId})
            """)
    void recordSessionAction(@Param("account") User account, @Param("action") String action,
                             @Param("ip") String ip, @Param("requestId") String requestId);

    record Account(String id, String username, String displayName, Role role, String organizationId,
                   String passwordHash) {
        User user() {
            return new User(id, username, displayName, role, organizationId);
        }
    }

    record User(String id, String username, String displayName, Role role, String organizationId) {}

    enum Role {
        EXTERNAL, INTERNAL
    }
}
