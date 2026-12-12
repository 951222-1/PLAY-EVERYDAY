-- Explicitly enable only the reviewed public text RPC; do not enable legacy authenticated/file writes.
begin;
update private.public_submission_settings set enabled=true where singleton=true;
commit;
select enabled as public_guest_text_enabled from private.public_submission_settings where singleton=true;
