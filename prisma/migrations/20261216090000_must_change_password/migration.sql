-- Staff accounts whose password was set by an ADMIN (account creation / password reset) must change it at the next
-- login before using the app (screen /admin/password; every other staff API answers 403 PASSWORD_CHANGE_REQUIRED).
-- Existing users (including the current ADMIN) are not affected: the column defaults to false.
ALTER TABLE "users" ADD COLUMN "must_change_password" BOOLEAN NOT NULL DEFAULT false;
