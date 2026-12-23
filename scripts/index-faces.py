#!/usr/bin/env python3

from __future__ import annotations

import argparse
import base64
import datetime as dt
import glob
import hashlib
import json
import os
import sys
from concurrent.futures import FIRST_COMPLETED, ProcessPoolExecutor, wait
from pathlib import Path, PurePosixPath
from typing import Any

import cv2
import numpy as np
import redis
from dotenv import load_dotenv
from insightface.app import FaceAnalysis

IMAGE_SUFFIXES = {
    ".jpg",
    ".jpeg",
    ".png",
    ".webp",
    ".heic",
    ".heif",
    ".tif",
    ".tiff",
}


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Scan image files with InsightFace and store face metadata in Kvrocks "
            "for the travel-photo-album app."
        )
    )
    parser.add_argument(
        "--section",
        action="append",
        default=[],
        help="Section id or section name to scan. Repeat to scan multiple sections.",
    )
    parser.add_argument(
        "--people-file",
        help="JSON file with known people and reference images for person-name matching.",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=0,
        help="Stop after indexing N images (default: 0 = no limit).",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Recompute face metadata even if a Kvrocks entry already exists.",
    )
    parser.add_argument(
        "--model",
        default="buffalo_l",
        help="InsightFace model pack name (default: buffalo_l).",
    )
    parser.add_argument(
        "--providers",
        default="CPUExecutionProvider",
        help="Comma-separated ONNX runtime providers.",
    )
    parser.add_argument(
        "--ctx-id",
        type=int,
        default=0,
        help="InsightFace ctx_id passed to FaceAnalysis.prepare (default: 0).",
    )
    parser.add_argument(
        "--det-size",
        type=int,
        default=640,
        help="Square detector size passed to FaceAnalysis.prepare (default: 640).",
    )
    parser.add_argument(
        "--match-threshold",
        type=float,
        default=0.45,
        help="Minimum cosine similarity for a known-person match (default: 0.45).",
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=0,
        help=(
            "Standalone mode worker processes. Default: auto "
            "(min(4, CPU/2)); use 1 to disable multiprocessing."
        ),
    )
    parser.add_argument(
        "--ort-threads",
        type=int,
        default=0,
        help=(
            "ONNX Runtime intra-op threads per process. Default: env "
            "FACE_ORT_THREADS or auto (split across standalone workers)."
        ),
    )
    parser.add_argument(
        "--worker",
        action="store_true",
        help=(
            "Run as a persistent JSON-lines worker for the Node face worker. "
            "Reads analysis requests from stdin and writes responses to stdout."
        ),
    )
    return parser.parse_args()


def env_int(name: str, default: int = 0) -> int:
    try:
        value = int(os.environ.get(name, ""))
        return value if value > 0 else default
    except ValueError:
        return default


def resolve_workers(args: argparse.Namespace) -> int:
    if args.workers > 0:
        return max(1, args.workers)
    configured = env_int("FACE_INDEX_WORKERS", 0)
    if configured > 0:
        return configured
    cpu_count = os.cpu_count() or 2
    return min(4, max(1, cpu_count // 2))


def resolve_ort_threads(args: argparse.Namespace, workers: int = 1) -> int:
    if args.ort_threads > 0:
        return args.ort_threads
    configured = env_int("FACE_ORT_THREADS", 0)
    if configured > 0:
        return configured
    if workers > 1:
        cpu_count = os.cpu_count() or workers
        return max(1, cpu_count // workers)
    return 0


def main() -> int:
    args = parse_args()
    repo_root = Path(__file__).resolve().parent.parent
    load_dotenv(repo_root / ".env")

    if args.worker:
        return run_worker(args)

    kv_url = os.environ.get("THUMB_KV_URL", "").strip()
    if not kv_url:
        print("THUMB_KV_URL is required", file=sys.stderr)
        return 1

    kv_prefix = os.environ.get("THUMB_KV_PREFIX", "travel-photo-album:thumb:v1").strip()
    redis_client = redis.Redis.from_url(kv_url, decode_responses=True)

    sections = resolve_sections(load_config(repo_root), args.section)
    if not sections:
        print("No matching sections found", file=sys.stderr)
        return 1

    tasks, skipped = collect_pending_tasks(
        sections,
        redis_client,
        kv_prefix,
        args.force,
        args.limit,
    )
    if not tasks:
        suffix = f" limit={args.limit}" if args.limit > 0 else ""
        print(f"done processed=0 indexed=0 skipped={skipped}{suffix}")
        return 0

    workers = resolve_workers(args)
    if workers <= 1 or len(tasks) <= 1:
        analysis = create_analysis(args)
        people_index = load_people_index(
            analysis,
            Path(args.people_file).expanduser() if args.people_file else None,
        )
        return run_sequential(
            args,
            tasks,
            skipped,
            redis_client,
            kv_prefix,
            analysis,
            people_index,
        )
    return run_parallel(args, tasks, skipped, kv_prefix, workers)


def collect_pending_tasks(
    sections: list[dict[str, Any]],
    redis_client: redis.Redis,
    kv_prefix: str,
    force: bool,
    limit: int,
) -> tuple[list[tuple[dict[str, Any], list[str], Path]], int]:
    tasks: list[tuple[dict[str, Any], list[str], Path]] = []
    skipped = 0
    batch: list[tuple[dict[str, Any], list[str], Path]] = []
    batch_size = 256

    def process_batch() -> bool:
        nonlocal skipped
        if not batch:
            return True
        if force:
            selected = batch
        else:
            pipe = redis_client.pipeline(transaction=False)
            key_counts: list[int] = []
            for section, relative_parts, _ in batch:
                keys = get_face_keys(kv_prefix, section, relative_parts)
                key_counts.append(len(keys))
                for key in keys:
                    pipe.exists(key)
            results = pipe.execute()
            selected = []
            offset = 0
            for task, count in zip(batch, key_counts):
                if any(results[offset:offset + count]):
                    skipped += 1
                else:
                    selected.append(task)
                offset += count
        for task in selected:
            if limit > 0 and len(tasks) >= limit:
                batch.clear()
                return False
            tasks.append(task)
        batch.clear()
        return True

    stop = False
    for section in sections:
        section_label = f"[{section['id']}] {section['name']}"
        section_path = Path(section["path"])
        if not section_path.exists():
            print(f"skip {section_label}: missing path {section_path}", file=sys.stderr)
            continue
        for image_path in iter_image_files(section_path):
            relative_parts = list(
                PurePosixPath(image_path.relative_to(section_path).as_posix()).parts
            )
            batch.append((section, relative_parts, image_path))
            if len(batch) >= batch_size:
                if not process_batch():
                    stop = True
                    break
        if stop:
            break
    if not stop:
        process_batch()
    return tasks, skipped


def run_sequential(
    args: argparse.Namespace,
    tasks: list[tuple[dict[str, Any], list[str], Path]],
    skipped: int,
    redis_client: redis.Redis,
    kv_prefix: str,
    analysis: FaceAnalysis,
    people_index: list[dict[str, Any]],
) -> int:
    processed = 0
    indexed = 0
    for section, relative_parts, image_path in tasks:
        section_label = f"[{section['id']}] {section['name']}"
        try:
            face_metadata = analyze_image(
                analysis,
                args.model,
                image_path,
                relative_parts,
                people_index,
                args.match_threshold,
            )
            write_face_metadata(redis_client, kv_prefix, section, relative_parts, face_metadata)
            indexed += 1
            print(
                f"indexed {section_label} {PurePosixPath(*relative_parts)} "
                f"faces={len(face_metadata.get('faces', []))} "
                f"people={','.join(face_metadata.get('personNames', [])) or '-'}"
            )
        except Exception as error:  # noqa: BLE001
            print(f"error {section_label} {image_path}: {error}", file=sys.stderr)
        processed += 1
    suffix = f" limit={args.limit}" if args.limit > 0 and processed >= args.limit else ""
    print(f"done processed={processed} indexed={indexed} skipped={skipped}{suffix}")
    return 0


def _worker_init(config: dict[str, Any]) -> None:
    analysis = create_analysis_values(
        model=config["model"],
        providers=config["providers"],
        ctx_id=config["ctx_id"],
        det_size=config["det_size"],
        ort_threads=config["ort_threads"],
    )
    people_path = Path(config["people_file"]).expanduser() if config["people_file"] else None
    people_index = load_people_index(analysis, people_path)
    redis_client = redis.Redis.from_url(config["kv_url"], decode_responses=True)
    _WORKER_STATE.update(
        {
            "analysis": analysis,
            "model": config["model"],
            "people_index": people_index,
            "match_threshold": config["match_threshold"],
            "redis_client": redis_client,
            "kv_prefix": config["kv_prefix"],
        }
    )


_WORKER_STATE: dict[str, Any] = {}


def _worker_process(
    section: dict[str, Any],
    relative_parts: list[str],
    image_path: Path,
) -> dict[str, Any]:
    try:
        face_metadata = analyze_image(
            _WORKER_STATE["analysis"],
            _WORKER_STATE["model"],
            image_path,
            relative_parts,
            _WORKER_STATE["people_index"],
            _WORKER_STATE["match_threshold"],
        )
        write_face_metadata(
            _WORKER_STATE["redis_client"],
            _WORKER_STATE["kv_prefix"],
            section,
            relative_parts,
            face_metadata,
        )
        return {
            "ok": True,
            "path": PurePosixPath(*relative_parts).as_posix(),
            "faces": len(face_metadata.get("faces", [])),
            "people": face_metadata.get("personNames", []),
        }
    except Exception as error:  # noqa: BLE001
        return {
            "ok": False,
            "path": PurePosixPath(*relative_parts).as_posix(),
            "error": str(error),
        }


def run_parallel(
    args: argparse.Namespace,
    tasks: list[tuple[dict[str, Any], list[str], Path]],
    skipped: int,
    kv_prefix: str,
    workers: int,
) -> int:
    kv_url = os.environ.get("THUMB_KV_URL", "").strip()
    ort_threads = resolve_ort_threads(args, workers)
    providers = [provider.strip() for provider in args.providers.split(",") if provider.strip()]
    config = {
        "model": args.model,
        "providers": providers,
        "ctx_id": args.ctx_id,
        "det_size": args.det_size,
        "ort_threads": ort_threads,
        "people_file": args.people_file,
        "match_threshold": args.match_threshold,
        "kv_url": kv_url,
        "kv_prefix": kv_prefix,
    }
    print(
        f"workers={workers} ort_threads={ort_threads or 'auto'} pending={len(tasks)} skipped={skipped}",
        file=sys.stderr,
    )
    processed = 0
    indexed = 0
    task_iter = iter(tasks)
    with ProcessPoolExecutor(
        max_workers=workers,
        initializer=_worker_init,
        initargs=(config,),
    ) as executor:
        futures: dict[Any, tuple[dict[str, Any], list[str], Path]] = {}

        def fill() -> None:
            while len(futures) < workers * 3:
                try:
                    task = next(task_iter)
                except StopIteration:
                    return
                future = executor.submit(_worker_process, *task)
                futures[future] = task

        fill()
        while futures:
            done, _ = wait(futures.keys(), return_when=FIRST_COMPLETED)
            for future in done:
                section, relative_parts, image_path = futures.pop(future)
                section_label = f"[{section['id']}] {section['name']}"
                try:
                    result = future.result()
                except Exception as error:  # noqa: BLE001
                    result = {
                        "ok": False,
                        "path": PurePosixPath(*relative_parts).as_posix(),
                        "error": str(error),
                    }
                processed += 1
                if result.get("ok"):
                    indexed += 1
                    print(
                        f"indexed {section_label} {result.get('path')} "
                        f"faces={result.get('faces', 0)} "
                        f"people={','.join(result.get('people', [])) or '-'}",
                        flush=True,
                    )
                else:
                    print(
                        f"error {section_label} {image_path}: {result.get('error')}",
                        file=sys.stderr,
                        flush=True,
                    )
            fill()
    suffix = f" limit={args.limit}" if args.limit > 0 and processed >= args.limit else ""
    print(f"done processed={processed} indexed={indexed} skipped={skipped}{suffix}")
    return 0


def create_analysis_values(
    *,
    model: str,
    providers: list[str],
    ctx_id: int,
    det_size: int,
    ort_threads: int,
) -> FaceAnalysis:
    analysis = create_lightweight_analysis(model, providers, ort_threads)
    if analysis is None:
        analysis = FaceAnalysis(name=model, providers=providers)
    analysis.prepare(ctx_id=ctx_id, det_size=(det_size, det_size))
    return analysis


def create_lightweight_analysis(
    model: str,
    providers: list[str],
    ort_threads: int,
) -> FaceAnalysis | None:
    """Load only the detection and recognition models used by analysis.get().

    Stock FaceAnalysis builds ONNX sessions for every model in the pack
    (including unused landmark/gender models), slowing bootstrap and wasting
    memory. Unknown model packs fall back to the stock loader.
    """
    import onnxruntime
    from insightface.app import FaceAnalysis
    from insightface.model_zoo.model_zoo import PickableInferenceSession
    from insightface.model_zoo.scrfd import SCRFD
    from insightface.model_zoo.arcface_onnx import ArcFaceONNX
    from insightface.utils import ensure_available

    onnxruntime.set_default_logger_severity(3)
    root = os.environ.get("INSIGHTFACE_HOME") or os.path.expanduser("~/.insightface")
    try:
        model_dir = ensure_available("models", model, root=root)
    except Exception:
        return None
    onnx_files = sorted(glob.glob(os.path.join(model_dir, "*.onnx")))

    def classify(filename: str) -> str | None:
        base = os.path.basename(filename).lower()
        if base.startswith("det_") or "scrfd" in base or "retinaface" in base:
            return "detection"
        if (
            base.startswith("w600k")
            or base.startswith("glintr")
            or "arcface" in base
        ):
            return "recognition"
        return None

    selected: dict[str, str] = {}
    for onnx_file in onnx_files:
        kind = classify(onnx_file)
        if kind and kind not in selected:
            selected[kind] = onnx_file
    if "detection" not in selected or "recognition" not in selected:
        return None

    session_options = onnxruntime.SessionOptions()
    if ort_threads and ort_threads > 0:
        session_options.intra_op_num_threads = ort_threads
        session_options.inter_op_num_threads = 1
        session_options.execution_mode = onnxruntime.ExecutionMode.ORT_SEQUENTIAL

    analysis = object.__new__(FaceAnalysis)
    analysis.models = {}
    analysis.model_dir = model_dir
    for kind, onnx_file in selected.items():
        session = PickableInferenceSession(
            onnx_file,
            sess_options=session_options,
            providers=providers,
        )
        inputs = session.get_inputs()
        input_shape = inputs[0].shape
        outputs = session.get_outputs()
        if len(outputs) >= 5:
            loaded = SCRFD(model_file=onnx_file, session=session)
        else:
            height = input_shape[2] if len(input_shape) >= 4 else None
            width = input_shape[3] if len(input_shape) >= 4 else None
            if (
                not isinstance(height, int)
                or not isinstance(width, int)
                or height != width
                or height < 112
                or height % 16 != 0
            ):
                return None
            loaded = ArcFaceONNX(model_file=onnx_file, session=session)
        if loaded.taskname in analysis.models:
            return None
        analysis.models[loaded.taskname] = loaded
    if "detection" not in analysis.models or "recognition" not in analysis.models:
        return None
    analysis.det_model = analysis.models["detection"]
    return analysis


def create_analysis(args: argparse.Namespace) -> FaceAnalysis:
    providers = [provider.strip() for provider in args.providers.split(",") if provider.strip()]
    return create_analysis_values(
        model=args.model,
        providers=providers,
        ctx_id=args.ctx_id,
        det_size=args.det_size,
        ort_threads=resolve_ort_threads(args, 1),
    )


def run_worker(args: argparse.Namespace) -> int:
    # Keep stdout exclusive to the JSON-lines protocol. Libraries such as
    # InsightFace may print during model download/initialization, so redirect
    # fd 1 (and Python's sys.stdout) to stderr and write protocol frames through
    # a duplicated descriptor.
    protocol_fd = os.dup(1)
    os.dup2(2, 1)
    protocol = os.fdopen(protocol_fd, "w", encoding="utf-8", buffering=1)
    sys.stdout = sys.stderr

    def emit(payload: dict[str, Any]) -> None:
        protocol.write(json.dumps(payload, separators=(",", ":")) + "\n")
        protocol.flush()

    try:
        analysis = create_analysis(args)
        people_index = load_people_index(
            analysis,
            Path(args.people_file).expanduser() if args.people_file else None,
        )
    except Exception as error:  # noqa: BLE001
        emit({"ready": False, "error": str(error)})
        return 1

    emit({"ready": True, "model": args.model, "people": len(people_index)})

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        request_id: Any = None
        try:
            request = json.loads(line)
            if not isinstance(request, dict):
                raise ValueError("request must be a JSON object")
            request_id = request.get("id")
            relative_parts = request.get("relativeParts")
            if (
                not isinstance(relative_parts, list)
                or not relative_parts
                or not all(isinstance(part, str) and part for part in relative_parts)
            ):
                raise ValueError("relativeParts must be a non-empty array of strings")

            image: np.ndarray | None = None
            image_base64 = request.get("imageBase64")
            image_path = request.get("imagePath")
            if isinstance(image_base64, str) and image_base64:
                raw = base64.b64decode(image_base64)
                image = cv2.imdecode(np.frombuffer(raw, dtype=np.uint8), cv2.IMREAD_COLOR)
                if image is None:
                    raise RuntimeError("unable to decode image")
            elif isinstance(image_path, str) and image_path:
                image = cv2.imread(image_path)
                if image is None:
                    raise RuntimeError("unable to read image")
            else:
                raise ValueError("imagePath or imageBase64 is required")

            result = analyze_decoded_image(
                analysis,
                args.model,
                image,
                relative_parts,
                people_index,
                args.match_threshold,
            )
            emit({"id": request_id, "ok": True, "data": result})
        except Exception as error:  # noqa: BLE001
            emit({"id": request_id, "ok": False, "error": str(error)})

    return 0


def load_config(repo_root: Path) -> dict[str, Any]:
    with (repo_root / "config.json").open("r", encoding="utf-8") as config_file:
        return json.load(config_file)


def resolve_sections(config: dict[str, Any], requested_sections: list[str]) -> list[dict[str, Any]]:
    all_sections: list[dict[str, Any]] = []
    for index, raw_section in enumerate(config.get("sections", [])):
        if not isinstance(raw_section, dict):
            continue

        resolved_path = resolve_section_path(raw_section)
        if not resolved_path:
            continue
        section = dict(raw_section)
        section["id"] = index
        section["path"] = resolved_path
        all_sections.append(section)

    if not requested_sections:
        return all_sections

    requested = {value.strip() for value in requested_sections if value.strip()}
    selected: list[dict[str, Any]] = []
    for section in all_sections:
        if str(section["id"]) in requested or str(section.get("name", "")).strip() in requested:
            selected.append(section)
    return selected


def resolve_section_path(section: dict[str, Any]) -> str | None:
    path_key = get_runtime_path_key()
    if path_key == "dockerPath":
        runtime_candidates = [section.get("dockerPath"), section.get("linuxPath")]
    elif path_key == "winPath":
        runtime_candidates = [section.get("winPath")]
    elif path_key == "macPath":
        runtime_candidates = [section.get("macPath")]
    else:
        runtime_candidates = [section.get("linuxPath")]

    candidates = [
        *runtime_candidates,
        section.get("pathWindows") if path_key == "winPath" else None,
        section.get("path"),
        section.get("dockerPath"),
        section.get("macPath"),
        section.get("linuxPath"),
        section.get("winPath"),
        section.get("pathWindows"),
    ]

    for candidate in candidates:
        if isinstance(candidate, str) and candidate.strip():
            return candidate.strip()
    return None


def iter_image_files(section_path: Path):
    for root, dirs, files in os.walk(section_path):
        dirs.sort()
        for name in sorted(files):
            if Path(name).suffix.lower() in IMAGE_SUFFIXES:
                yield Path(root) / name


def face_metadata_exists(
    redis_client: redis.Redis,
    kv_prefix: str,
    section: dict[str, Any],
    relative_parts: list[str],
) -> bool:
    keys = get_face_keys(kv_prefix, section, relative_parts)
    return any(bool(redis_client.exists(key)) for key in keys)


def analyze_image(
    analysis: FaceAnalysis,
    model_name: str,
    image_path: Path,
    relative_parts: list[str],
    people_index: list[dict[str, Any]],
    match_threshold: float,
) -> dict[str, Any]:
    image = cv2.imread(str(image_path))
    if image is None:
        raise RuntimeError("unable to read image")
    return analyze_decoded_image(
        analysis,
        model_name,
        image,
        relative_parts,
        people_index,
        match_threshold,
    )


def analyze_decoded_image(
    analysis: FaceAnalysis,
    model_name: str,
    image: np.ndarray,
    relative_parts: list[str],
    people_index: list[dict[str, Any]],
    match_threshold: float,
) -> dict[str, Any]:
    detected_faces = analysis.get(image)
    stored_faces: list[dict[str, Any]] = []
    person_names: set[str] = set()

    for index, face in enumerate(detected_faces):
        bbox = getattr(face, "bbox", None)
        embedding = getattr(face, "embedding", None)
        if bbox is None or embedding is None:
            continue

        x1, y1, x2, y2 = [float(value) for value in bbox.tolist()]
        matched_person = match_person(embedding, people_index, match_threshold)
        if matched_person and matched_person.get("name"):
            person_names.add(matched_person["name"])

        stored_faces.append(
            {
                "faceId": build_face_id(relative_parts, index, x1, y1, x2, y2),
                "box": {
                    "x": round(x1, 2),
                    "y": round(y1, 2),
                    "width": round(max(0.0, x2 - x1), 2),
                    "height": round(max(0.0, y2 - y1), 2),
                },
                "detectorScore": round(float(getattr(face, "det_score", 0.0)), 6),
                "embedding": round_embedding(embedding),
                "personId": matched_person["id"] if matched_person else None,
                "personName": matched_person["name"] if matched_person else None,
                "matchScore": matched_person["score"] if matched_person else None,
            }
        )

    return {
        "model": model_name,
        "analyzedAt": dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "personNames": sorted(person_names),
        "faces": stored_faces,
    }


def round_embedding(embedding: Any) -> list[float]:
    values = np.asarray(embedding, dtype=np.float32)
    return [round(float(value), 6) for value in values.tolist()]


def build_face_id(
    relative_parts: list[str],
    index: int,
    x1: float,
    y1: float,
    x2: float,
    y2: float,
) -> str:
    return hashlib.sha1(
        json.dumps(
            {
                "filePath": "/".join(relative_parts),
                "index": index,
                "bbox": [round(x1, 2), round(y1, 2), round(x2, 2), round(y2, 2)],
            },
            separators=(",", ":"),
        ).encode("utf-8")
    ).hexdigest()


def load_people_index(
    analysis: FaceAnalysis,
    people_file: Path | None,
) -> list[dict[str, Any]]:
    if not people_file:
        return []
    if not people_file.exists():
        raise FileNotFoundError(f"people file does not exist: {people_file}")

    with people_file.open("r", encoding="utf-8") as handle:
        raw_people = json.load(handle)

    if isinstance(raw_people, dict):
        if "people" in raw_people:
            people_records = raw_people["people"]
        elif len(raw_people) == 0:
            people_records = []
        else:
            people_records = raw_people
    else:
        people_records = raw_people
    if not isinstance(people_records, list):
        raise ValueError("people file must be an array or an object with a people array")

    index: list[dict[str, Any]] = []
    for person in people_records:
        if not isinstance(person, dict):
            continue

        person_id = str(person.get("id") or person.get("name") or "").strip()
        person_name = str(person.get("name") or person_id).strip()
        reference_images = person.get("referenceImages") or person.get("reference_images") or []
        if not person_id or not person_name or not isinstance(reference_images, list):
            continue

        embeddings: list[np.ndarray] = []
        for reference_image in reference_images:
            reference_path = Path(str(reference_image)).expanduser()
            if not reference_path.is_absolute():
                reference_path = (people_file.parent / reference_path).resolve()
            embeddings.extend(extract_reference_embeddings(analysis, reference_path))

        if not embeddings:
            raise ValueError(f"person {person_name} has no usable face embeddings")

        average_embedding = np.mean(np.stack(embeddings), axis=0)
        average_embedding = normalize_embedding(average_embedding)
        index.append({"id": person_id, "name": person_name, "embedding": average_embedding})

    return index


def extract_reference_embeddings(analysis: FaceAnalysis, image_path: Path) -> list[np.ndarray]:
    image = cv2.imread(str(image_path))
    if image is None:
        raise RuntimeError(f"unable to read reference image {image_path}")

    faces = analysis.get(image)
    if not faces:
        raise RuntimeError(f"no faces found in reference image {image_path}")

    return [normalize_embedding(np.asarray(face.embedding, dtype=np.float32)) for face in faces if getattr(face, "embedding", None) is not None]


def normalize_embedding(embedding: np.ndarray) -> np.ndarray:
    norm = float(np.linalg.norm(embedding))
    if norm == 0.0:
        raise ValueError("zero-length embedding")
    return embedding / norm


def match_person(
    embedding: Any,
    people_index: list[dict[str, Any]],
    match_threshold: float,
) -> dict[str, Any] | None:
    if not people_index:
        return None

    candidate = normalize_embedding(np.asarray(embedding, dtype=np.float32))
    best_match: dict[str, Any] | None = None
    for person in people_index:
        score = float(np.dot(candidate, person["embedding"]))
        if score < match_threshold:
            continue
        if best_match is None or score > best_match["score"]:
            best_match = {"id": person["id"], "name": person["name"], "score": round(score, 6)}
    return best_match


def write_face_metadata(
    redis_client: redis.Redis,
    kv_prefix: str,
    section: dict[str, Any],
    relative_parts: list[str],
    payload: dict[str, Any],
) -> None:
    encoded = json.dumps(payload, separators=(",", ":"))
    registry_value = "/".join(relative_parts)
    for key in get_face_keys(kv_prefix, section, relative_parts):
        redis_client.set(key, encoded)
    for registry_key in get_face_registry_keys(kv_prefix, section):
        redis_client.sadd(registry_key, registry_value)


def get_face_keys(kv_prefix: str, section: dict[str, Any], relative_parts: list[str]) -> list[str]:
    relative_path = "/".join(relative_parts)
    return [build_stored_face_key(kv_prefix, alias, relative_path) for alias in get_section_key_aliases(section)]


def get_face_registry_keys(kv_prefix: str, section: dict[str, Any]) -> list[str]:
    return [build_face_registry_key(kv_prefix, alias) for alias in get_section_key_aliases(section)]


def build_stored_face_key(kv_prefix: str, section_key: str, file_path: str) -> str:
    payload = json.dumps(
        {"sectionKey": section_key, "filePath": file_path, "kind": "face-meta"},
        separators=(",", ":"),
    )
    return f"{kv_prefix}:face-meta:{hashlib.sha1(payload.encode('utf-8')).hexdigest()}"


def build_face_registry_key(kv_prefix: str, section_key: str) -> str:
    payload = json.dumps(
        {"sectionKey": section_key, "kind": "face-registry"},
        separators=(",", ":"),
    )
    return f"{kv_prefix}:face-registry:{hashlib.sha1(payload.encode('utf-8')).hexdigest()}"


def get_section_key_aliases(section: dict[str, Any]) -> list[str]:
    aliases: set[str] = set()
    host_root = os.environ.get("MEDIA_ROOT_HOST_PATH", "/Volumes/photo").strip() or "/Volumes/photo"
    container_root = os.environ.get("MEDIA_ROOT_CONTAINER_PATH", "/media/nas/photo").strip() or "/media/nas/photo"

    for candidate in [
        section.get("path"),
        section.get("dockerPath"),
        section.get("macPath"),
        section.get("linuxPath"),
        section.get("winPath"),
        section.get("pathWindows"),
        section.get("name"),
    ]:
        if not isinstance(candidate, str) or not candidate.strip():
            continue

        normalized = candidate.strip()
        aliases.add(normalized)

        host_to_container = remap_section_key(normalized, host_root, container_root)
        if host_to_container:
            aliases.add(host_to_container)

        container_to_host = remap_section_key(normalized, container_root, host_root)
        if container_to_host:
            aliases.add(container_to_host)

    return sorted(aliases) or ["section"]


def remap_section_key(section_key: str, from_root: str, to_root: str) -> str | None:
    if not section_key or not from_root or not to_root:
        return None
    if section_key == from_root:
        return to_root
    if section_key.startswith(f"{from_root}/"):
        return f"{to_root}{section_key[len(from_root):]}"
    return None


def get_runtime_path_key() -> str:
    if sys.platform == "darwin":
        return "macPath"
    if os.name == "nt":
        return "winPath"
    if is_running_in_docker():
        return "dockerPath"
    return "linuxPath"


def is_running_in_docker() -> bool:
    marker = os.environ.get("DOCKER_CONTAINER", "").strip()
    if marker == "1":
        return True

    if Path("/.dockerenv").exists():
        return True

    try:
        cgroup = Path("/proc/1/cgroup").read_text(encoding="utf-8").lower()
    except OSError:
        return False

    return "docker" in cgroup or "containerd" in cgroup or "kubepods" in cgroup


if __name__ == "__main__":
    raise SystemExit(main())
