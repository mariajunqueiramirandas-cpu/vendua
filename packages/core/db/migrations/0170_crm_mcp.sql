-- CRM MCP server (Streamable HTTP + OAuth 2.1 + PKCE + revocable Personal Access Tokens)
-- Platform tables: RLS keys on the vendua.control GUC like control_sessions and leads.
-- All secrets (OAuth codes, access tokens, refresh tokens, PATs, client secrets) are stored
-- exclusively as SHA-256 hex digests.

create table if not exists mcp_oauth_clients (
  client_id text primary key check (char_length(client_id) between 8 and 200),
  client_secret_hash text check (client_secret_hash is null or char_length(client_secret_hash) = 64),
  client_name text not null check (char_length(client_name) between 1 and 200),
  redirect_uris text[] not null check (cardinality(redirect_uris) between 1 and 20),
  token_endpoint_auth_method text not null default 'none'
    check (token_endpoint_auth_method in ('none', 'client_secret_post', 'client_secret_basic')),
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
alter table mcp_oauth_clients enable row level security;
drop policy if exists staff_all on mcp_oauth_clients;
create policy staff_all on mcp_oauth_clients for all
  using (current_setting('vendua.control', true) = '1')
  with check (current_setting('vendua.control', true) = '1');
grant select, insert, update, delete on mcp_oauth_clients to vendua_app;

create table if not exists mcp_oauth_codes (
  code_hash text primary key check (char_length(code_hash) = 64),
  client_id text not null check (char_length(client_id) between 8 and 500),
  client_name text not null check (char_length(client_name) between 1 and 200),
  redirect_uri text not null check (char_length(redirect_uri) between 8 and 1000),
  code_challenge text not null check (char_length(code_challenge) between 43 and 128),
  code_challenge_method text not null default 'S256' check (code_challenge_method = 'S256'),
  resource text check (resource is null or char_length(resource) <= 500),
  scopes text[] not null check (cardinality(scopes) between 1 and 10),
  profile_id text not null check (char_length(profile_id) between 4 and 100),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);
create index if not exists mcp_oauth_codes_expires on mcp_oauth_codes (expires_at);
alter table mcp_oauth_codes enable row level security;
drop policy if exists staff_all on mcp_oauth_codes;
create policy staff_all on mcp_oauth_codes for all
  using (current_setting('vendua.control', true) = '1')
  with check (current_setting('vendua.control', true) = '1');
grant select, insert, update, delete on mcp_oauth_codes to vendua_app;

create table if not exists mcp_tokens (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('pat', 'oauth')),
  label text not null check (char_length(label) between 1 and 200),
  client_id text check (client_id is null or char_length(client_id) <= 500),
  token_hash text not null unique check (char_length(token_hash) = 64),
  token_prefix text not null check (char_length(token_prefix) between 4 and 24),
  refresh_hash text unique check (refresh_hash is null or char_length(refresh_hash) = 64),
  scopes text[] not null check (cardinality(scopes) between 1 and 10),
  resource text check (resource is null or char_length(resource) <= 500),
  profile_id text not null check (char_length(profile_id) between 4 and 100),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  expires_at timestamptz,
  refresh_expires_at timestamptz,
  revoked_at timestamptz
);
create index if not exists mcp_tokens_active on mcp_tokens (revoked_at, expires_at);
alter table mcp_tokens enable row level security;
drop policy if exists staff_all on mcp_tokens;
create policy staff_all on mcp_tokens for all
  using (current_setting('vendua.control', true) = '1')
  with check (current_setting('vendua.control', true) = '1');
grant select, insert, update, delete on mcp_tokens to vendua_app;
