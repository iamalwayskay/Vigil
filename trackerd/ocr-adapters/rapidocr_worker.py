#!/usr/bin/env python3
"""Optional OCR argv adapter; use an interpreter with rapidocr installed."""
import json
import sys


def main(paths):
    # Imported only in this short-lived process. No dependency in trackerd.
    from rapidocr import RapidOCR
    engine = RapidOCR()
    results = []
    for path in paths:
        result = engine(path)
        boxes = getattr(result, "boxes", None)
        texts = getattr(result, "txts", None)
        results.append({"boxes": boxes.tolist() if boxes is not None else [],
                        "texts": list(texts) if texts is not None else []})
    print(json.dumps(results, ensure_ascii=False))


if __name__ == "__main__":
    main(sys.argv[1:])
