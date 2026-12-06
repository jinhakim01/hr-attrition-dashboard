# 누가, 왜 떠나는가 — G1 야근 리스크 리포트

CHRO를 청중으로 한 이직 분석 스크롤리텔링 대시보드입니다.

- 데이터: IBM HR Analytics Employee Attrition & Performance (교수 제공 Google Sheets). 페이지가 열릴 때마다 시트 CSV를 직접 불러와 브라우저에서 계산합니다. 데이터는 레포에 들어 있지 않습니다.
- 시각화: 직원 1명 = 점 1개 (Canvas). 장면마다 같은 점이 출구 → 막대 → 건물로 재배치됩니다.
- 의견/Q&A: Supabase(Postgres) `comments` 테이블에 저장. 공개용 anon 키 + RLS(읽기·쓰기만 허용).
- 조작: 스크롤 또는 ← → 키로 장면 이동.
