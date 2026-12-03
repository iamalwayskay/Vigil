#!/usr/bin/env python3
"""Optional Florence-2 OCR argv adapter. No packages are installed by Vigil.

Requires torch, transformers and pillow in your chosen interpreter. Florence-2
uses its model repository's custom code; select a repository you trust. Other
HF vision/OCR architectures can replace the processor/model calls while keeping
the same stdout protocol.
"""
import json
import os
import sys


def main(paths):
    import torch
    from PIL import Image
    from transformers import AutoModelForCausalLM, AutoProcessor
    name = os.environ.get("VIGIL_HF_OCR_MODEL", "microsoft/Florence-2-base")
    processor = AutoProcessor.from_pretrained(name, trust_remote_code=True)
    model = AutoModelForCausalLM.from_pretrained(name, trust_remote_code=True).eval()
    results = []
    for path in paths:
        with Image.open(path) as source:
            image = source.convert("RGB")
        inputs = processor(text="<OCR_WITH_REGION>", images=image, return_tensors="pt")
        with torch.inference_mode():
            tokens = model.generate(**inputs, max_new_tokens=1024, do_sample=False)
        text = processor.batch_decode(tokens, skip_special_tokens=False)[0]
        parsed = processor.post_process_generation(text, task="<OCR_WITH_REGION>",
                                                    image_size=image.size)["<OCR_WITH_REGION>"]
        boxes = []
        for quad in parsed.get("quad_boxes", []):
            boxes.append([[float(quad[i]), float(quad[i + 1])] for i in range(0, 8, 2)])
        results.append({"boxes": boxes, "texts": parsed.get("labels", [])})
    print(json.dumps(results, ensure_ascii=False))


if __name__ == "__main__":
    main(sys.argv[1:])
