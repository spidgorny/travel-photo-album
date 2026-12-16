FROM python:3.11-slim
WORKDIR /app
COPY docker/siglip/requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir torch==2.7.1 --index-url https://download.pytorch.org/whl/cpu && \
    pip install --no-cache-dir -r requirements.txt
COPY scripts/siglip-service.py /app/siglip-service.py
ENV HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1
EXPOSE 8091
CMD ["python", "/app/siglip-service.py"]
