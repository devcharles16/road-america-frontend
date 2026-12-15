-- Blog images: storage bucket and featured-image alt text.
-- Run once in the Supabase SQL editor BEFORE deploying the backend change that
-- adds POST /api/admin/blog/images. Safe to re-run.
--
-- Uploads go through the admin API (server/routes/blogRouter.js), which checks
-- the admin role, file type and size, and writes with the service role. No
-- browser (anon/authenticated) upload policy is needed or added here.

-- 1. Optional description of the featured image, shown to screen readers.
alter table public.blog_posts add column if not exists image_alt text;

-- 2. Public-read bucket for blog images (5 MB, JPEG/PNG/WebP).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('blog-images', 'blog-images', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

-- 3. Check the result. "public" must be true for images to show on the blog.
select id, public, file_size_limit, allowed_mime_types from storage.buckets where id = 'blog-images';
-- If the bucket already existed and public = false, images will not display.
-- Making it public exposes every file in it by URL; review its contents first
-- (see the read-only diagnostics), then, if approved:
--   update storage.buckets set public = true where id = 'blog-images';
