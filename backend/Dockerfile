# ==============================================================================
# Nexus Command — FastAPI + Python 3.12 + spaCy PII + NetworkX + WeasyPrint
# Memory-safe sequential pip layers (WSL2 Docker Desktop friendly, no venv chown)
# ==============================================================================
FROM python:3.12-slim

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PATH="/opt/venv/bin:$PATH"

# System libraries required by WeasyPrint for forensic executive PDF generation
RUN apt-get update && apt-get install -y --no-install-recommends \
    libpango-1.0-0 \
    libpangocairo-1.0-0 \
    libgdk-pixbuf-2.0-0 \
    libffi8 \
    shared-mime-info \
    fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/*

RUN python -m venv /opt/venv

# Layer 1: Core API, DB, Security, NetworkX, WeasyPrint, Dev Tools
RUN /opt/venv/bin/pip install \
    "fastapi>=0.115.0,<1.0.0" \
    "uvicorn[standard]>=0.34.0,<1.0.0" \
    "pydantic[email]>=2.10.0,<3.0.0" \
    "pydantic-settings>=2.7.0,<3.0.0" \
    "sqlalchemy[asyncio]>=2.0.36,<3.0.0" \
    "asyncpg>=0.30.0,<1.0.0" \
    "alembic>=1.14.0,<2.0.0" \
    "pgvector>=0.3.6,<1.0.0" \
    "httpx>=0.28.0,<1.0.0" \
    "google-genai>=1.0.0,<2.0.0" \
    "pyjwt>=2.10.0,<3.0.0" \
    "pwdlib[argon2]>=0.2.1,<1.0.0" \
    "cryptography>=44.0.0,<46.0.0" \
    "phonenumbers>=8.13.50,<10.0.0" \
    "networkx>=3.4.0,<4.0.0" \
    "jinja2>=3.1.4,<4.0.0" \
    "markdown>=3.7,<4.0" \
    "weasyprint>=63.0,<69.0" \
    "pytest>=8.3.0,<9.0.0" \
    "pytest-asyncio>=0.25.0,<1.0.0" \
    "aiosqlite>=0.20.0,<1.0.0" \
    "ruff>=0.9.0,<1.0.0"

# Layer 2: Multilingual local PII NER (ES/EN/DE)
RUN /opt/venv/bin/pip install \
    "spacy>=3.8.0,<3.9.0" \
    "https://github.com/explosion/spacy-models/releases/download/es_core_news_sm-3.8.0/es_core_news_sm-3.8.0-py3-none-any.whl" \
    "https://github.com/explosion/spacy-models/releases/download/en_core_web_sm-3.8.0/en_core_web_sm-3.8.0-py3-none-any.whl" \
    "https://github.com/explosion/spacy-models/releases/download/de_core_news_sm-3.8.0/de_core_news_sm-3.8.0-py3-none-any.whl"

# Layer 3: Phase 3 Multimodal Discovery (PDF, DOCX, Multipart, Offline Whisper Audio)
RUN /opt/venv/bin/pip install \
    "python-multipart>=0.0.20,<1.0.0" \
    "pypdf>=5.1.0,<6.0.0" \
    "python-docx>=1.1.2,<2.0.0" \
    "faster-whisper>=1.1.0,<2.0.0"

WORKDIR /app

RUN addgroup --system app && adduser --system --ingroup app app \
    && mkdir -p /home/app/.cache && chown -R app:app /home/app /app

COPY --chown=app:app pyproject.toml alembic.ini ./
COPY --chown=app:app alembic ./alembic
COPY --chown=app:app app ./app
COPY --chown=app:app tests ./tests

USER app
EXPOSE 8000

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
