package com.docflow.backend.transfer;

import com.docflow.backend.auth.AccountMapper.Role;
import com.docflow.backend.auth.SessionService;
import com.docflow.backend.project.FileView;
import com.docflow.backend.transfer.TransferRecords.*;
import com.docflow.backend.web.ApiException;
import jakarta.servlet.http.*;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import java.time.*;
import java.util.*;
import static com.docflow.backend.web.ApiException.Error.*;
import static com.docflow.backend.web.ApiException.REQUEST_ID;

@RestController
@RequestMapping("/api/v1")
class ReviewController {
    private final TransferRecords records;
    private final ProjectWindows windows;
    private final SessionService sessions;
    private final Clock clock;
    ReviewController(TransferRecords records,ProjectWindows windows,SessionService sessions,Clock clock){
        this.records=records; this.windows=windows; this.sessions=sessions; this.clock=clock;
    }
    private Actor writer(HttpServletRequest req,HttpServletResponse res){
        return new Actor(sessions.requireWriteUser(req),req.getRemoteAddr(),res.getHeader(REQUEST_ID));
    }
    private static void require(boolean ok){if(!ok)throw new ApiException(ROLE_FORBIDDEN);}
    record Approval(List<FileVersion> files,String comment){}
    record Selection(long version){}
    record Event(String projectId,String action,String taskId,String name,Long bytes){}
    record Accepted(boolean accepted){}
    record Notice(String id,String projectId,Instant time,String action,String name,String reason,Instant effectiveClosesAt){}

    @PostMapping("/projects/{id}/approve-files")
    @Transactional
    FileView[] approve(@PathVariable String id,@RequestBody Approval body,@RequestHeader("Idempotency-Key") String key,
                       HttpServletRequest req,HttpServletResponse res){
        Actor a=writer(req,res);
        require(a.user().role()==Role.INTERNAL);
        if(body.files==null||body.files.isEmpty()||body.files.size()>100||
           body.comment!=null&&body.comment.length()>200) throw new ApiException(INVALID_ARGUMENT);
        return records.idempotent(a,"APPROVE",key,List.of(id,body),FileView[].class,200,()->{
            var result=new ArrayList<FileView>();
            var seen=new HashSet<String>();
            for(var ref:body.files){
                if(ref==null||!ref.valid()||!seen.add(ref.fileId()))throw new ApiException(INVALID_ARGUMENT);
                var file=records.file(ref.fileId(),true);
                if(!id.equals(file.projectId())||file.archivedAt()!=null||!"SUBMITTED".equals(file.state()))
                    throw new ApiException(STATE_CONFLICT);
                file.requireVersion(ref.version());
                if("APPROVED".equals(file.reviewStatus()))throw new ApiException(STATE_CONFLICT);
                records.db.sql("""
                    UPDATE file_record SET review_status='APPROVED',reviewed_at=:time,reviewed_by=:actor,
                    review_comment=:comment,version=version+1 WHERE id=:id
                    """).param("time",LocalDateTime.now(clock)).param("actor",a.user().id())
                    .param("comment",body.comment).param("id",file.id()).update();
                records.audit(a,id,file.id(),file.returnOfFileId()==null?"CHECK_PASS":"RECHECK_PASS",null,null,
                        file.version(),body.comment,null,null);
                result.add(records.file(file.id(),true).view());
            }
            return result.toArray(FileView[]::new);
        });
    }

    @PutMapping("/files/{id}/auto-submit-selection")
    @Transactional
    FileView choose(@PathVariable String id,@RequestBody Selection body,@RequestHeader("Idempotency-Key") String key,
                    HttpServletRequest req,HttpServletResponse res){
        Actor a=writer(req,res);
        require(a.user().role()==Role.EXTERNAL);
        ProjectWindows.requireOrganization(a,windows.project(records.file(id).projectId()));
        return records.idempotent(a,"SELECT_VERSION",key,List.of(id,body),FileView.class,200,()->{
            var f=records.file(id);
            var window=windows.lock(f.phaseId());
            ProjectWindows.requireOrganization(a,window.project());
            window.requireOpen(LocalDateTime.now(clock));
            records.requireEditable(f.projectId(),f.phaseId(),new FileVersion(id,body.version));
            records.choose(f.logicalFileId(),id,true);
            records.db.sql("UPDATE file_record SET version=version+1 WHERE logical_file_id=? AND archived_at IS NULL AND deleted_at IS NULL")
                    .param(f.logicalFileId()).update();
            records.audit(a,f.projectId(),id,"SELECT_VERSION",null);
            return records.file(id,true).view();
        });
    }

    @GetMapping("/files/{id}/revisions")
    List<FileView> revisions(@PathVariable String id,HttpServletRequest req){
        var user=sessions.requireUser(req);
        var f=records.file(id);
        if(user.role()==Role.EXTERNAL&&!windows.project(f.projectId()).organizationId().equals(user.organizationId()))
            throw new ApiException(RESOURCE_NOT_FOUND);
        return records.revisions(f.logicalFileId(),user.role()==Role.INTERNAL);
    }

    record Decision(String fileId,String action,String userId,Instant time,String reason){}
    @GetMapping("/files/{id}/review-history")
    List<Decision> history(@PathVariable String id,HttpServletRequest req){
        require(sessions.requireUser(req).role()==Role.INTERNAL);
        return records.db.sql("""
          SELECT a.file_id,a.action,a.actor_id,a.occurred_at,a.reason FROM audit_log a
          JOIN file_record f ON a.file_id=f.id WHERE f.logical_file_id=? AND a.result='SUCCESS'
          AND a.action IN ('CHECK_PASS','RECHECK_PASS','RETURN') ORDER BY a.id DESC
          """).param(records.file(id).logicalFileId()).query((rs,n)->new Decision(rs.getString(1),rs.getString(2),
             rs.getString(3),rs.getObject(4,LocalDateTime.class).toInstant(ZoneOffset.UTC),Objects.toString(rs.getString(5),""))).list();
    }

    @GetMapping("/notifications")
    List<Notice> notices(HttpServletRequest req){
        var user=sessions.requireUser(req);
        require(user.role()==Role.EXTERNAL);
        return records.db.sql("""
           SELECT a.id,a.project_id,a.occurred_at,a.action,f.name,a.reason,a.effective_closes_at
           FROM audit_log a JOIN project p ON p.id=a.project_id LEFT JOIN file_record f ON f.id=a.file_id
           WHERE p.organization_id=? AND a.result='SUCCESS' AND a.action IN ('GRANT','RETURN','CHECK_PASS','RECHECK_PASS')
           ORDER BY a.id DESC
           """).param(user.organizationId()).query((rs,n)->new Notice(rs.getString(1),rs.getString(2),
                rs.getObject(3,LocalDateTime.class).toInstant(ZoneOffset.UTC),rs.getString(4),rs.getString(5),
                Objects.toString(rs.getString(6),""),rs.getObject(7)==null?null:rs.getObject(7,LocalDateTime.class).toInstant(ZoneOffset.UTC))).list();
    }

    @PostMapping("/transfer-events")
    @Transactional
    Accepted event(@RequestBody Event e,@RequestHeader("Idempotency-Key") String key,HttpServletRequest req,HttpServletResponse res){
        Actor a=writer(req,res);
        ProjectWindows.requireOrganization(a,windows.project(e.projectId));
        var allowed=a.user().role()==Role.INTERNAL?
            Set.of("DOWNLOAD_PAUSE","DOWNLOAD_RESUME","DOWNLOAD_CANCEL","DOWNLOAD_FAILED","DOWNLOAD_VERIFIED"):
            Set.of("UPLOAD_PAUSE","UPLOAD_RESUME","UPLOAD_RESELECT","UPLOAD_RETRY","UPLOAD_FAILED","UPLOAD_LOCAL_CANCEL","UPLOAD_RESTORED","FILE_CONFLICT");
        if(e.action==null||!allowed.contains(e.action)||e.taskId==null||e.taskId.isBlank()||e.taskId.length()>128||
           e.name==null||e.name.isBlank()||e.name.length()>255||e.bytes==null||e.bytes<0)throw new ApiException(INVALID_ARGUMENT);
        return records.idempotent(a,"EVENT",key,e,Accepted.class,200,()->{
            records.audit(a,e.projectId,null,e.action,null);
            records.db.sql("UPDATE audit_log SET source='CLIENT',task_id=?,name=?,bytes=?,result=? WHERE id=LAST_INSERT_ID()")
              .params(e.taskId,e.name,e.bytes,e.action.endsWith("FAILED")||e.action.endsWith("CONFLICT")?"FAILURE":"SUCCESS").update();
            return new Accepted(true);
        });
    }
}
