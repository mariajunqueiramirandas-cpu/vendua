alter table copilot_actions drop constraint copilot_actions_kind_check;
alter table copilot_actions add constraint copilot_actions_kind_check
  check (kind in ('store.pause', 'store.resume', 'store.operations', 'store.special_day',
    'product.update', 'products.price', 'products.link_options', 'coupon.create', 'coupon.update',
    'site.build', 'site.revise'));
