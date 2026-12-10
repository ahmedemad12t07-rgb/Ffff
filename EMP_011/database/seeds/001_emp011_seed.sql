-- EMP-011 Initial Governance Seed (NO fabricated accounts or pre-approved risk limits)
INSERT INTO roles (id, name, description, rank) VALUES
  ('CEO', 'Supreme AI CEO', 'Institutional oversight and critical recovery approval', 100),
  ('MGR-003', 'Director of Risk & Capital', 'Risk policy creation, approval, halt and recovery authority', 80),
  ('EMP-011', 'Supreme Capital Management Specialist', 'Capital risk validation, sizing, simulations and reporting (read-only)', 60),
  ('OTHER_EMPLOYEE', 'Authorized Institutional Specialist', 'Submit trade validation requests and read permitted results', 30)
ON CONFLICT (id) DO NOTHING;

INSERT INTO system_versions (id, software_version, formula_version, schema_version, status) VALUES
  ('EMP-011-V4', '4.0.0', 'F-v4.0.0', '001_emp011_initial', 'NOT_ESTABLISHED')
ON CONFLICT (id) DO NOTHING;
