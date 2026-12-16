-- Blog images: storage bucket, featured-image alt text, edit-conflict trigger.
-- Run once in the Supabase SQL editor BEFORE deploying the backend change that
-- adds POST /api/admin/blog/images. Safe to re-run.
--
-- Uploads go through the admin API (server/routes/blogRouter.js), which checks
-- the admin role, file type and size, and writes with the service role. No
-- browser (anon/authenticated) upload policy is needed or added here.

-- 1. Optional description of the featured image, shown to screen readers.
alter table public.blog_posts add column if not exists image_alt text;

-- 2. Edit-conflict protection: any change to an article that doesn't set
--    updated_at itself (e.g. a dashboard edit) still gets a new updated_at, so
--    the admin API's compare-and-swap update can detect it.
create or replace function public.blog_posts_touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.updated_at is not distinct from old.updated_at then
    new.updated_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists blog_posts_touch_updated_at on public.blog_posts;
create trigger blog_posts_touch_updated_at
  before update on public.blog_posts
  for each row execute function public.blog_posts_touch_updated_at();

-- 3. Public-read bucket for blog images (5 MB, JPEG/PNG/WebP).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('blog-images', 'blog-images', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

-- 4. Check the result. "public" must be true for images to show on the blog.
select id, public, file_size_limit, allowed_mime_types from storage.buckets where id = 'blog-images';
-- If the bucket already existed and public = false, images will not display.
-- Making it public exposes every file in it by URL; review its contents first
-- (see the read-only diagnostics), then, if approved:
--   update storage.buckets set public = true where id = 'blog-images';
