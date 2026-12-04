-- North Jersey Resells — run once in Supabase SQL editor (or as a migration).
create extension if not exists pgcrypto;

-- ---------- admins ----------
create table if not exists admins (user_id uuid primary key references auth.users on delete cascade);
alter table admins enable row level security;
create or replace function is_admin() returns boolean language sql stable security definer set search_path=public as
$$ select exists(select 1 from admins where user_id = auth.uid()) $$;
create policy "admins self read" on admins for select using (user_id = auth.uid());

-- ---------- catalog ----------
create table if not exists products(
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 200),
  description text default '',
  price numeric(10,2) not null check (price >= 0),
  quantity int not null default 0 check (quantity >= 0),
  category text default '',
  featured boolean default false,
  new_arrival boolean default false,
  active boolean default true,
  created_at timestamptz default now(),
  updated_at timestamptz default now());
create table if not exists product_images(
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references products on delete cascade,
  image_url text not null,
  display_order int default 0);
create table if not exists collections(
  id uuid primary key default gen_random_uuid(),
  name text not null, description text default '', cover_image text,
  active boolean default true, display_order int default 0, created_at timestamptz default now());
create table if not exists product_collections(
  product_id uuid references products on delete cascade,
  collection_id uuid references collections on delete cascade,
  primary key(product_id, collection_id));
create table if not exists testimonials(
  id uuid primary key default gen_random_uuid(),
  image_url text not null, active boolean default true, display_order int default 0,
  created_at timestamptz default now());
create table if not exists settings(key text primary key, value text);
insert into settings(key,value) values
 ('about_title','Hand-checked. North Jersey based.'),
 ('about_text','We source, authenticate and ship sneakers, streetwear and accessories. Every piece is inspected before it is listed.'),
 ('about_image','assets/img/stock.jpg'),
 ('instagram','northjerseyresells'),
 ('shipping_cost','10')
on conflict do nothing;

-- ---------- orders ----------
create table if not exists orders(
  id uuid primary key default gen_random_uuid(),
  confirmation_code text unique not null,
  idempotency_key uuid unique not null,
  customer_name text not null, customer_email text not null,
  fulfillment text not null check (fulfillment in ('shipping','pickup','delivery')),
  shipping_information text default '', notes text default '',
  subtotal numeric(10,2) not null, shipping_cost numeric(10,2) not null, total numeric(10,2) not null,
  status text not null default 'pending' check (status in ('pending','confirmed','processing','shipped','completed','cancelled')),
  payment_status text not null default 'unpaid',
  notified boolean default false,
  created_at timestamptz default now());
create table if not exists order_items(
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references orders on delete cascade,
  product_id uuid references products on delete set null,
  product_name text not null, image_url text, unit_price numeric(10,2) not null,
  quantity int not null check (quantity > 0), item_subtotal numeric(10,2) not null);
create table if not exists activity_log(
  id bigint generated always as identity primary key,
  action text not null, detail text, created_at timestamptz default now());
create table if not exists contact_messages(
  id uuid primary key default gen_random_uuid(),
  name text not null, email text not null, message text not null, created_at timestamptz default now());

-- ---------- RLS ----------
alter table products enable row level security;
alter table product_images enable row level security;
alter table collections enable row level security;
alter table product_collections enable row level security;
alter table testimonials enable row level security;
alter table settings enable row level security;
alter table orders enable row level security;
alter table order_items enable row level security;
alter table activity_log enable row level security;
alter table contact_messages enable row level security;

create policy "public read products" on products for select using (active or is_admin());
create policy "public read images" on product_images for select using (true);
create policy "public read collections" on collections for select using (active or is_admin());
create policy "public read pc" on product_collections for select using (true);
create policy "public read testimonials" on testimonials for select using (active or is_admin());
create policy "public read settings" on settings for select using (true);

create policy "admin all products" on products for all using (is_admin()) with check (is_admin());
create policy "admin all images" on product_images for all using (is_admin()) with check (is_admin());
create policy "admin all collections" on collections for all using (is_admin()) with check (is_admin());
create policy "admin all pc" on product_collections for all using (is_admin()) with check (is_admin());
create policy "admin all testimonials" on testimonials for all using (is_admin()) with check (is_admin());
create policy "admin all settings" on settings for all using (is_admin()) with check (is_admin());
create policy "admin orders" on orders for all using (is_admin()) with check (is_admin());
create policy "admin order items" on order_items for all using (is_admin()) with check (is_admin());
create policy "admin log" on activity_log for all using (is_admin()) with check (is_admin());
create policy "admin messages" on contact_messages for all using (is_admin()) with check (is_admin());
-- No public insert on orders: customers go through place_order() only.

-- ---------- activity log triggers ----------
create or replace function log_change() returns trigger language plpgsql security definer set search_path=public as $$
begin
  insert into activity_log(action,detail) values (tg_table_name||' '||lower(tg_op),
    coalesce((case when tg_op='DELETE' then to_jsonb(old) else to_jsonb(new) end)->>'name',
             (case when tg_op='DELETE' then to_jsonb(old) else to_jsonb(new) end)->>'confirmation_code',''));
  if tg_op='UPDATE' and tg_table_name='products' then new.updated_at=now(); end if;
  return case when tg_op='DELETE' then old else new end;
end $$;
drop trigger if exists t_log_products on products;
create trigger t_log_products before insert or update or delete on products for each row execute function log_change();
drop trigger if exists t_log_collections on collections;
create trigger t_log_collections after insert or update or delete on collections for each row execute function log_change();
drop trigger if exists t_log_orders on orders;
create trigger t_log_orders after insert or update on orders for each row execute function log_change();

-- ---------- atomic order placement ----------
-- items: [{"id":uuid,"qty":int}], customer: {name,email,fulfillment,shipping,notes}
create or replace function place_order(p_key uuid, p_items jsonb, p_customer jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  v_order orders; it jsonb; pr products; v_sub numeric:=0; v_ship numeric; v_code text;
  v_name text:=trim(p_customer->>'name'); v_email text:=lower(trim(p_customer->>'email'));
  v_ful text:=p_customer->>'fulfillment'; v_shipinfo text:=coalesce(trim(p_customer->>'shipping'),'');
  alphabet text:='ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; i int;
begin
  -- duplicate submit → return the existing order
  select * into v_order from orders where idempotency_key=p_key;
  if found then return jsonb_build_object('code',v_order.confirmation_code,'id',v_order.id,'duplicate',true); end if;

  if v_name is null or length(v_name)<1 or length(v_name)>120 then raise exception 'Name is required'; end if;
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Valid email is required'; end if;
  if v_ful not in ('shipping','pickup','delivery') then raise exception 'Invalid fulfillment'; end if;
  if v_ful<>'pickup' and length(v_shipinfo)<5 then raise exception 'Address is required'; end if;
  if jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)=0 or jsonb_array_length(p_items)>50 then raise exception 'Cart is empty'; end if;
  if (select count(*) from orders where customer_email=v_email and created_at>now()-interval '1 minute')>=3 then
    raise exception 'Too many orders, wait a minute'; end if;

  -- lock rows in stable order to avoid deadlocks; check stock
  for pr in select * from products where id in (select (x->>'id')::uuid from jsonb_array_elements(p_items) x) order by id for update loop
    null;
  end loop;
  for it in select * from jsonb_array_elements(p_items) loop
    select * into pr from products where id=(it->>'id')::uuid;
    if not found or not pr.active then raise exception 'An item is no longer available'; end if;
    if (it->>'qty')::int<1 then raise exception 'Invalid quantity'; end if;
    if pr.quantity < (it->>'qty')::int then raise exception '% only has % left', pr.name, pr.quantity; end if;
    v_sub := v_sub + pr.price*(it->>'qty')::int;
  end loop;

  v_ship := case when v_ful='shipping' then coalesce((select value::numeric from settings where key='shipping_cost'),10) else 0 end;
  loop
    v_code:='NJR-'; for i in 1..6 loop v_code:=v_code||substr(alphabet,1+floor(random()*32)::int,1); end loop;
    exit when not exists(select 1 from orders where confirmation_code=v_code);
  end loop;

  insert into orders(confirmation_code,idempotency_key,customer_name,customer_email,fulfillment,shipping_information,notes,subtotal,shipping_cost,total)
  values (v_code,p_key,v_name,v_email,v_ful,v_shipinfo,left(coalesce(p_customer->>'notes',''),1000),v_sub,v_ship,v_sub+v_ship)
  returning * into v_order;

  for it in select * from jsonb_array_elements(p_items) loop
    select * into pr from products where id=(it->>'id')::uuid;
    insert into order_items(order_id,product_id,product_name,image_url,unit_price,quantity,item_subtotal)
    values (v_order.id,pr.id,pr.name,(select image_url from product_images where product_id=pr.id order by display_order limit 1),
            pr.price,(it->>'qty')::int,pr.price*(it->>'qty')::int);
    update products set quantity=quantity-(it->>'qty')::int where id=pr.id;
  end loop;

  return jsonb_build_object('code',v_code,'id',v_order.id,'subtotal',v_sub,'shipping',v_ship,'total',v_sub+v_ship);
end $$;
revoke all on function place_order(uuid,jsonb,jsonb) from public;
grant execute on function place_order(uuid,jsonb,jsonb) to anon, authenticated;

-- Customer can look up their own order summary by code+email (for the confirmation screen).
create or replace function get_order(p_code text, p_email text) returns jsonb language sql security definer set search_path=public as $$
  select jsonb_build_object('order',to_jsonb(o)-'idempotency_key'-'notified','items',
    (select jsonb_agg(to_jsonb(i)) from order_items i where i.order_id=o.id))
  from orders o where o.confirmation_code=upper(p_code) and o.customer_email=lower(p_email) $$;
grant execute on function get_order(text,text) to anon, authenticated;

-- Admin: cancelling an order puts stock back (once).
create or replace function cancel_order(p_id uuid) returns void language plpgsql security definer set search_path=public as $$
begin
  if not is_admin() then raise exception 'not allowed'; end if;
  if (select status from orders where id=p_id for update)='cancelled' then return; end if;
  update products p set quantity=p.quantity+i.quantity from order_items i where i.order_id=p_id and i.product_id=p.id;
  update orders set status='cancelled' where id=p_id;
end $$;

-- Admin: atomic +/- stock (never below zero).
create or replace function adjust_stock(p_id uuid, p_delta int) returns int language plpgsql security definer set search_path=public as $$
declare q int;
begin
  if not is_admin() then raise exception 'not allowed'; end if;
  update products set quantity=greatest(0,quantity+p_delta) where id=p_id returning quantity into q;
  return q;
end $$;

-- ---------- storage ----------
insert into storage.buckets(id,name,public) values ('media','media',true) on conflict do nothing;
create policy "media public read" on storage.objects for select using (bucket_id='media');
create policy "media admin write" on storage.objects for insert with check (bucket_id='media' and is_admin());
create policy "media admin update" on storage.objects for update using (bucket_id='media' and is_admin());
create policy "media admin delete" on storage.objects for delete using (bucket_id='media' and is_admin());
