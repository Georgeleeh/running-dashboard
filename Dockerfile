# Run Log: Garmin running dashboard. Builds for the machine it's built on
# (arm64 on a 64-bit Raspberry Pi; use `docker buildx --platform linux/arm64` to build elsewhere).
FROM python:3.12-slim

# tzdata so TZ=Europe/London etc. works: run times, "today" and the plan's Done/Missed depend on it
RUN apt-get update && apt-get install -y --no-install-recommends tzdata \
    && rm -rf /var/lib/apt/lists/*

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    RUNLOG_DATA=/data \
    TZ=Europe/London

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY *.py ./
COPY templates/ templates/
COPY static/ static/

# Runs as uid 1000 (the default user on Raspberry Pi OS), so files in the mounted data folder are yours
RUN useradd --uid 1000 --create-home runlog && mkdir -p /data && chown runlog /data
USER runlog
VOLUME /data
EXPOSE 5050

HEALTHCHECK --interval=60s --timeout=5s --start-period=20s \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:5050/healthz', timeout=4)" || exit 1

# One worker: the caches are plain JSON files. Threads keep the page responsive during a sync,
# and the long timeout covers a first sync that downloads many run files.
CMD ["gunicorn", "--bind", "0.0.0.0:5050", "--workers", "1", "--threads", "4", "--timeout", "600", \
     "--access-logfile", "-", "app:app"]
