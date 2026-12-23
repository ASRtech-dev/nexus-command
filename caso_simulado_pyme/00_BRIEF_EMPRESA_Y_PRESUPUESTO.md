# 📂 Caso Simulado Completo de Consultoría PyME — SolerPack Distribución S.L.

> **⚠️ Aviso de Datos 100% Sintéticos:**  
> *Suministros Soler & Hijos S.L. (SolerPack Distribución)*, todos los nombres propios, CIF/DNI, cuentas IBAN, correos, pedidos y cifras de esta carpeta son **100% ficticios**, creados exclusivamente para realizar una prueba completa de consultoría de procesos y automatización de bajo coste en **Nexus Command**.

---

## 1. Ficha de la Empresa (para dar de alta en `/clients`)

| Campo en Nexus Command | Valor recomendado para la prueba |
| :--- | :--- |
| **Company Name** | `SolerPack Distribución PyME` |
| **Industry** | `B2B Packaging & HoReCa Distribution` |
| **Lifecycle Stage** | `discovery` |
| **Country / Size** | `ES` · `28 empleados` |
| **Baseline Hourly Rate** | `34` €/h *(coste empresa medio administración + almacén)* |
| **Monthly Retainer objetivo** | `950` €/mes *(bajo coste + gobernanza 7 Circuit Breakers)* |
| **Tech Stack** | `Holded, Excel, Email, WhatsApp, Google Drive` |
| **PII Blocklist Terms** | `SolerPack, Suministros Soler, TarifaVIP2026, ClienteEstrella` |

### Interlocutores clave (para pestaña `Contacts` en `/clients`)
- **Sponsor (Dirección):** `Roberto Soler` — Director General (`roberto.soler@solerpack-demo.example`)
- **Champion (Operaciones):** `Elena Martínez` — Jefa de Administración (`elena.martinez@solerpack-demo.example`)
- **Technical Owner (Almacén):** `Marcos Vidal` — Encargado de Almacén (`marcos.vidal@solerpack-demo.example`)

---

## 2. Objetivo Comercial y Restricción de Bajo Presupuesto

- **Problema que siente el cliente:** Tardamos casi medio día en confirmar pedidos B2B urgentes de restaurantes y hoteles, cometemos errores de referencias/precios (~14% de pedidos con retrabajo) y el equipo administrativo hace horas extra cada viernes.
- **Restricción estricta de presupuesto:**
  - **Techo de inversión inicial:** máximo **3.500 € – 4.000 €** *(no quieren cambiar de ERP ni pagar licencias de 600 €/mes)*.
  - **Payback exigido por Dirección:** recuperar la inversión en **menos de 6 meses**.
  - **Requisito legal (RGPD):** prohibido pegar facturas, IBANs o listas de clientes en ChatGPT público.

---

## 3. Inventario del Dossier (Simulación de Consultoría Real)

| Archivo | Rol en una consultoría real | Qué descubre en Nexus Command |
| :--- | :--- | :--- |
| `01_sop_teorico_desactualizado.md` | Manual oficial de la empresa | Muestra la versión "bonita" (3 pasos, 15 min) sin mencionar parches ni esperas. |
| `02_entrevista_operaciones_realidad.txt` | Entrevista real con Administración + Almacén | Destapa los **pasos fantasma** (WhatsApp, Excel histórico NVA, copias manuales a Holded) + datos PII ficticios. |
| `03_export_erp_30_dias.csv` | **Event Log de 30 días** (Process Mining Lite) | Demuestra matemáticamente con fechas dónde está el **cuello de botella TOC** (esperas de 120–210 min en validación de stock/precios) y el 14% de rebotes. |
| `04_diario_tiempos_3_dias.csv` | **Time & Friction Log** de Elena (3 días) | Confirma tiempos reales de trabajo (*Touch Time*) vs. interrupciones y doble archivo inútil. |
| `05_hilo_correos_incidencia.eml` | Queja real-simulada de un cliente VIP | Contiene DNI, CIF, IBAN y teléfonos ficticios para verificar el **Firewall PII de 4 capas** y el impacto en negocio. |
| `06_guion_grabacion_audio_60s.md` | **Guion para tu propia nota de voz** | Léelo y grábalo en `.mp3` o `.wav` para probar la transcripción local (`faster-whisper`) + PII + RAG. |

---

## 4. Cómo ejecutar la prueba completa en Nexus Command (Orden Recomendado)

1. **Crea el cliente** `SolerPack Distribución PyME` en **`1. Clientes PyME y Procesos`** con los datos de la tabla superior y añade sus 3 contactos.
2. **Sube los archivos `01` a `05` (y tu audio grabado del `06`)** en **`2. Estudio IA de Procesos → Pestaña 1`** *(o suéltalos en `shared_intake/solerpack/` si activas `WF-A1` en `n8n`)*.
   - Comprueba que **ningún DNI, CIF, IBAN, email ni término de `PII Blocklist` (`SolerPack`, `TarifaVIP2026`) aparece en claro** en `transcript_redacted`.
3. **Crea el proceso `As-Is` desde el Descubrimiento** (o usa los datos reales del dossier: `420 pedidos/mes`, `14% tasa de error`, `34 €/h`) y abre la **Pestaña 2 (`17 Metodologías y ROI`)**.
4. **Ajusta la sensibilidad CFO** (`Rate/h = 65` o `75`, prueba `0.7× Conservador` vs `1.0× Base`) y pulsa **`🔬 Run 17 Methodologies + OPI-P + ROI`**:
   - Fíjate en qué pasos recomienda **ELIMINAR a coste 0 €** (como el Excel histórico), cuáles **ESTANDARIZAR / Poka-Yoke** (formulario estructurado para quitar WhatsApps libres), cuáles **MANTENER HUMANOS** (negociación VIP) y cuáles **AUTOMATIZAR con `n8n` local + HITL**.
5. **Optimiza en Pestaña 3 (`⚡ Optimize Selected As-Is → To-Be`)**, revisa la tarjeta verde **Antes vs. Después**, compila el borrador **`n8n` (`active: false`)** y pruébalo en `http://localhost:5679`.
6. **Abre el Agente IA (`🤖 Nexus AI Agent`)** y pregúntale: *"¿Cuál es el mayor cuello de botella de SolerPack y cómo automatizamos al menor coste respetando su presupuesto?"* → aprueba una acción **HITL**.
7. **Sella la Propuesta Comercial SOW (`📑 Seal Commercial SOW (WF-F1) →`)** y descarga el **PDF sellado con SHA-256** en **`5. Reportes Ejecutivos`**.
