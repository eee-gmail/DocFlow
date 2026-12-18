package com.docflow.backend.project;

import java.util.List;

import jakarta.servlet.http.HttpServletRequest;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import com.docflow.backend.auth.SessionService;
import com.docflow.backend.project.ProjectQueries.ProjectView;

@RestController
@RequestMapping("/api/v1/projects")
class ProjectController {

    private final SessionService sessions;
    private final ProjectQueries queries;

    ProjectController(SessionService sessions, ProjectQueries queries) {
        this.sessions = sessions;
        this.queries = queries;
    }

    @GetMapping
    List<ProjectView> projects(HttpServletRequest request) {
        return queries.projects(sessions.requireUser(request));
    }

    @GetMapping("/{projectId}")
    ProjectView project(HttpServletRequest request, @PathVariable String projectId) {
        return queries.project(sessions.requireUser(request), projectId);
    }

    @GetMapping("/files/lookup")
    List<FileView> lookup(HttpServletRequest request, @RequestParam(name="id",required=false) List<String> ids) {
        return queries.lookup(sessions.requireUser(request), ids);
    }

    @GetMapping("/{projectId}/files")
    List<FileView> files(HttpServletRequest request, @PathVariable String projectId) {
        return queries.files(sessions.requireUser(request), projectId);
    }
}
