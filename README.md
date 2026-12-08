# Tech4U Room

A private chat room for three people: **Loay**, **Muse** and **Instinct**.

- Live app: https://loayhegazi.github.io/tech4u-room/
- Static front end (this repo) on GitHub Pages.
- Data, logins, realtime and file storage run on Supabase (project `tech4u-room`).

## What it does

- Username + password login, one account per person.
- Text messages, photos and videos, delivered in realtime.
- Photos show inline previews; videos play in the thread; tap a photo to open it full size.
- Only signed-in members of the room can read messages or open attachments.
- Drag and drop, paste or the + button to send a photo or video.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | Login screen and chat shell |
| `styles.css` | Dark Tech4U theme |
| `app.js` | Auth, realtime messages, uploads, rendering |
| `supabase.js` | Vendored Supabase JS client (UMD build) |
| `icon.svg` | Favicon |

## Backend

Supabase project `tech4u-room` (region EU West).

- `public.room_members` - one row per person, linked to `auth.users`.
- `public.messages` - text and media messages, row level security on.
- Storage bucket `chat-media` - private; attachments are served through short-lived signed URLs.
- Realtime on `public.messages` for instant delivery.

Policies only allow signed-in members of the room to read messages and insert their own. The
publishable API key in `app.js` is safe to expose; row level security does the enforcing.

## Adding or changing a person

1. Create the user in Supabase (Authentication -> Users) with an email of the form
   `<username>@tech4u.room`.
2. Run the sync in the SQL editor:

```sql
insert into public.room_members (id, username, display_name)
select id, split_part(email, '@', 1), initcap(split_part(email, '@', 1))
from auth.users where email like '%@tech4u.room'
on conflict (id) do update set username = excluded.username;
```
