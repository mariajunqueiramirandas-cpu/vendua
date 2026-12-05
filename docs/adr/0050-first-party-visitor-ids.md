# ADR 0050: First-party browser and session IDs for analytics

- Status: Accepted (supersedes [ADR 0028](0028-privacy-first-platform-analytics.md))
- Date: 2026-12-05

## Context

The marketing site's daily IP and User-Agent hash can merge different browsers behind a shared
address, and cannot recognize a browser the next day. The storefront's tab ID counts a reopened tab
as a new session even if the browser just visited. Neither can measure returning browsers.

## Decision

- The marketing site and each storefront use separate first-party random browser and session IDs.
  Browser IDs expire after roughly 13 months. A session changes after 30 minutes without measured
  activity. Storage is local to the origin and the IDs are not used across storefronts, in ads, or
  to match a browser to contact details. They identify browsers, not people.
- For this first-party measurement, Venduá relies on legitimate interest to understand and improve
  the site and storefronts, without a consent banner. The marketing site's privacy page discloses
  storage, purpose, retention, and how to clear the browser code. Existing consent requirements
  for storefront custom events are unchanged.
- The marketing site still sends no beacon when DNT or GPC is active. The storefront doesn't send a
  persistent browser ID for those visits. When persistent storage is unavailable on an otherwise
  measurable visit, the marketing site falls back to the daily hash and the storefront falls back
  to the tab ID. The merchant admin's daily-hash collector is unchanged.
- Report views, sessions, unique browsers, and returning browsers separately. A returning browser
  visited during the period and also before it, or on more than one day within it. Existing data
  without browser IDs can't be reclassified as unique or returning browser counts.
- Keep the 13-month analytics event retention horizon, traffic filtering, cross-tenant safeguards
  and staff reporting of ADR 0028. Add nullable columns so old and new releases can share the
  database during rollout; don't backfill browser IDs from IP or User-Agent.
- The site also measures signup CTA clicks and accepted contact or partner submissions using
  fixed action names, never the form answers. Only campaign labels and referrer hostname carry to
  signup; the site's browser ID does not. Staff see source aggregates for store creation and the
  first order.
- Each storefront carries validated landing source and browser/session IDs to checkout. Core records
  payment and refund milestones from the provider state in the same transaction, without shopper
  details. These milestones belong to the order and do not create new browsing sessions or views.
