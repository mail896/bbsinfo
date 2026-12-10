-- BBS Info 1.6.0: PDFs als Redaktionsdateien in Beiträgen und Ausgaben.
-- Additiv: bestehende Bilder bleiben unverändert, neue PDF-Zeilen tragen ihren Dateinamen.
-- Rückweg nur, solange keine Zeile mit media_type 'application/pdf' existiert:
--   ALTER TABLE editor_images DROP COLUMN file_name,
--     MODIFY media_type ENUM('image/jpeg', 'image/png', 'image/webp') NOT NULL;
ALTER TABLE editor_images
  MODIFY media_type ENUM('image/jpeg', 'image/png', 'image/webp', 'application/pdf') NOT NULL,
  ADD COLUMN file_name VARCHAR(200) NULL AFTER byte_size;
