# Kit de Pruebas de Ingesta y Procesamiento (No Extenso)

Esta carpeta contiene **9 archivos cortos** (uno por cada formato soportado) diseñados para probar en pocos segundos el pipeline completo de **Nexus Command**:

1. **Extracción de texto / audio** (`pypdf`, `python-docx`, `faster-whisper`, texto/CSV/JSON/EML/LOG).
2. **Firewall PII Local** (redacción automática de DNI/NIE/CIF, IBAN, teléfonos, emails, personas e IPs).
3. **Motor Heurístico + RAG `pgvector`** (detección de sistemas como `Odoo`, `SAP`, `Excel`, volúmenes, tiempos y puntos de dolor).
4. **Deduplicación SHA-256** (si subes el mismo archivo dos veces, devuelve `deduplicated: true`).

---

## Cómo probarlo en 3 pasos

1. **Desde la UI (`Estudio IA de Procesos → Pestaña 1`):**
   - Selecciona cualquier cliente PyME (ej. *FerreMax*).
   - Sube uno o varios archivos de esta carpeta (con `Use Gemini` desactivado para probar modo 100% local \$0, o activado para ver la rehidratación sin fugas PII).
   - Comprueba en la respuesta que **ningún DNI, IBAN, email o teléfono aparece en claro** en `transcript_redacted`.

2. **Búsquedas RAG sugeridas (Pestaña 1 o Copiloto):**
   - `facturas manuales Excel Odoo retrasos`
   - `pedidos SAP cuello de botella Holded`
   - `timeout sincronización duplicados`

3. **Prueba automática con n8n (`WF-A1`):**
   - Copia cualquiera de estos archivos dentro de `shared_intake/` mientras `WF-A1` esté activo en `http://localhost:5679` para verlo ingerirse solo.

---

## Inventario de archivos

| Archivo | Formato | Qué valida principalmente |
| :--- | :---: | :--- |
| `01_entrevista_cliente.txt` | `.txt` | DNI, IBAN, email, teléfono, `Odoo`/`Excel`/`WhatsApp`, 320 facturas |
| `02_manual_sop_pedidos.md` | `.md` | `SAP`, `Email`, `Excel`, 180 pedidos, retrabajo y cuellos de botella |
| `03_correo_incidencia_cliente.eml` | `.eml` | Cabeceras email, CIF `B-28015865`, `Holded`, `HubSpot`, `Jira` |
| `04_registro_errores_erp.csv` | `.csv` | Tabular CSV con emails, teléfonos y tiempos de espera |
| `05_evento_webhook_crm.json` | `.json` | Payload estructurado con PII y métricas operativas |
| `06_log_sincronizacion.log` | `.log` | IP interna `192.168.10.45`, errores `n8n` / `PostgreSQL` |
| `07_auditoria_proceso_pyme.pdf` | `.pdf` | Extracción PDF multipárrafo (`pypdf`) + chunking + PII |
| `08_ficha_levantamiento_procesos.docx` | `.docx` | Extracción Word (`python-docx`) + sistemas y tiempos |
| `09_nota_voz_prueba.wav` | `.wav` | Transcripción local de audio (`faster-whisper`) sin API externa |
