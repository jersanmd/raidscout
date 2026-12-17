-- servers has column-level SELECT grants; 20261222000000_join_by_request.sql added
-- servers.join_by_request without one, so reading it failed: the switch in Server Settings always
-- showed "off" and the no-clan screen of a new account showed "there is no clan on this site".
GRANT SELECT (join_by_request) ON public.servers TO authenticated, anon;
