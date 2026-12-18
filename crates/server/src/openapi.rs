use axum::{
    Json,
    http::{StatusCode, header},
    response::IntoResponse,
};
use serde_json::{Value, json};

pub async fn openapi_json() -> Json<Value> {
    Json(json!({
        "openapi": "3.1.0",
        "info": {
            "title": "Tiscord API",
            "version": env!("CARGO_PKG_VERSION"),
            "description": "Versioned REST API contract (/api/v1/) with backward-compatible /api/ aliases."
        },
        "servers": [
            { "url": "/api/v1", "description": "Versioned API v1" },
            { "url": "/api", "description": "Legacy compatible API" }
        ],
        "components": {
            "securitySchemes": {
                "BearerAuth": { "type": "http", "scheme": "bearer", "bearerFormat": "JWT" }
            },
            "schemas": {
                "ApiError": {
                    "type": "object",
                    "required": ["error", "code"],
                    "properties": {
                        "error": { "type": "string" },
                        "code": {
                            "type": "string",
                            "enum": ["BAD_REQUEST", "UNAUTHORIZED", "FORBIDDEN", "NOT_FOUND", "CONFLICT", "RATE_LIMITED", "INTERNAL_ERROR"]
                        }
                    }
                },
                "NodeInfo": {
                    "type": "object",
                    "properties": {
                        "node_id": { "type": "string" },
                        "name": { "type": "string" },
                        "version": { "type": "string" },
                        "capabilities": { "type": "array", "items": { "type": "string" } }
                    }
                },
                "SessionItem": {
                    "type": "object",
                    "properties": {
                        "id": { "type": "string" },
                        "user_agent": { "type": ["string", "null"] },
                        "created_at": { "type": "integer" },
                        "last_seen_at": { "type": "integer" },
                        "is_current": { "type": "boolean" }
                    }
                }
            }
        },
        "paths": {
            "/node/info": {
                "get": {
                    "summary": "Get node metadata and capabilities",
                    "responses": {
                        "200": { "description": "Node metadata", "content": { "application/json": { "schema": { "$ref": "#/components/schemas/NodeInfo" } } } }
                    }
                }
            },
            "/auth/login": {
                "post": {
                    "summary": "Sign in with username and password",
                    "responses": {
                        "200": { "description": "Authenticated session and JWT" },
                        "401": { "description": "Invalid credentials", "content": { "application/json": { "schema": { "$ref": "#/components/schemas/ApiError" } } } }
                    }
                }
            },
            "/auth/logout": {
                "post": {
                    "summary": "Revoke the current session",
                    "security": [{ "BearerAuth": [] }],
                    "responses": {
                        "200": { "description": "Session revoked" },
                        "401": { "description": "Unauthorized", "content": { "application/json": { "schema": { "$ref": "#/components/schemas/ApiError" } } } }
                    }
                }
            },
            "/auth/sessions": {
                "get": {
                    "summary": "List active sessions for the current user",
                    "security": [{ "BearerAuth": [] }],
                    "responses": {
                        "200": { "description": "Active sessions", "content": { "application/json": { "schema": { "type": "array", "items": { "$ref": "#/components/schemas/SessionItem" } } } } },
                        "401": { "description": "Unauthorized", "content": { "application/json": { "schema": { "$ref": "#/components/schemas/ApiError" } } } }
                    }
                }
            },
            "/me": {
                "get": {
                    "summary": "Get current authenticated user profile",
                    "security": [{ "BearerAuth": [] }],
                    "responses": {
                        "200": { "description": "User profile" },
                        "401": { "description": "Unauthorized", "content": { "application/json": { "schema": { "$ref": "#/components/schemas/ApiError" } } } }
                    }
                },
                "delete": {
                    "summary": "Permanently delete current account with re-confirmation",
                    "security": [{ "BearerAuth": [] }],
                    "responses": {
                        "200": { "description": "Account deleted and sessions invalidated" },
                        "400": { "description": "Confirmation mismatch", "content": { "application/json": { "schema": { "$ref": "#/components/schemas/ApiError" } } } },
                        "401": { "description": "Invalid password or unauthorized", "content": { "application/json": { "schema": { "$ref": "#/components/schemas/ApiError" } } } }
                    }
                }
            },
            "/me/export": {
                "get": {
                    "summary": "Export authenticated user's own account data",
                    "security": [{ "BearerAuth": [] }],
                    "responses": {
                        "200": { "description": "User data export JSON" },
                        "401": { "description": "Unauthorized", "content": { "application/json": { "schema": { "$ref": "#/components/schemas/ApiError" } } } }
                    }
                }
            }
        }
    }))
}

pub async fn swagger_docs_html() -> impl IntoResponse {
    const HTML: &str = r#"<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Tiscord API v1 Docs</title>
  <style>
    body { font-family: system-ui, sans-serif; margin: 24px; background: #111418; color: #e6e8ec; }
    a { color: #60a5fa; }
    code { background: #1e242c; padding: 2px 6px; border-radius: 4px; }
    pre { background: #181d24; padding: 14px; border-radius: 8px; overflow: auto; }
  </style>
</head>
<body>
  <h1>Tiscord OpenAPI v1</h1>
  <p>Machine-readable OpenAPI 3.1 schema: <a href="/api/v1/openapi.json"><code>/api/v1/openapi.json</code></a></p>
  <p>All error responses include both human-readable <code>error</code> and machine-readable <code>code</code> fields, plus an <code>X-Request-Id</code> response header.</p>
  <p>Legacy <code>/api/*</code> routes remain active for backward compatibility with existing clients.</p>
</body>
</html>"#;
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
        HTML,
    )
}
