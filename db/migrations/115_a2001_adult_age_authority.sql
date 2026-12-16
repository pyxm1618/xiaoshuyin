CREATE OR REPLACE FUNCTION app.mp_actor(c uuid) RETURNS boolean LANGUAGE plpgsql
  SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  PERFORM set_config('app.mp_case',c::text,true);
  PERFORM 1 FROM accounts a JOIN persons p ON p.account_id=a.id
    JOIN family_members m ON m.person_id=p.id JOIN families f ON f.id=m.family_id
    JOIN cases k ON k.family_id=f.id JOIN person_compliance_profiles profile ON profile.person_id=p.id
    WHERE a.id=app_account_id() AND p.id=app_person_id() AND f.id=app_family_id() AND k.id=c
      AND a.status='ACTIVE' AND app_current_purpose()='FAMILY_MANAGEMENT'
      AND f.created_by_person_id=p.id AND profile.age_band='ADULT' AND NOT profile.minor_mode
      AND profile.effective_at<=clock_timestamp() AND profile.verified_source IN
        ('SELF_STATEMENT','OTHER_MEMBER_RELAY','GUARDIAN_RELAY','GUARDIAN_OBSERVATION')
    FOR SHARE OF a,p,m,profile NOWAIT;
  RETURN FOUND;
END $$;
