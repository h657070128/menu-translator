# Django API + the Node recognizer it shells out to. Build context: repo root.
FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1
RUN apt-get update && apt-get install -y --no-install-recommends nodejs npm && rm -rf /var/lib/apt/lists/*
WORKDIR /srv
COPY travels-menu/package*.json travels-menu/
RUN cd travels-menu && npm ci --omit=dev
COPY travels-menu travels-menu
RUN touch travels-menu/.env
COPY backend/requirements.txt backend/
RUN pip install --no-cache-dir -r backend/requirements.txt
COPY backend backend
WORKDIR /srv/backend
ENV RECOGNIZER_DIR=/srv/travels-menu DJANGO_DEBUG=0
CMD ["sh", "-c", "python manage.py migrate --noinput && exec gunicorn config.wsgi --bind [::]:${PORT:-8000} --workers 1 --threads 4 --timeout 300"]
