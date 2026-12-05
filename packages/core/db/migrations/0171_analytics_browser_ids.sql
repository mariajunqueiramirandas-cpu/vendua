alter table web_analytics_events
  add column visitor_id uuid,
  add column session_id uuid;

alter table analytics_events
  add column visitor_id uuid;

create index web_analytics_browser_day
  on web_analytics_events (property, visitor_id, day) where visitor_id is not null;

create index storefront_analytics_browser_at
  on analytics_events (tenant_id, visitor_id, at)
  where name = 'page_view' and visitor_id is not null;
