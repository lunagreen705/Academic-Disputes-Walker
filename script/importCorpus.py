
import hashlib
import io
import json
import re
import tarfile
import xml.etree.ElementTree as ET

from pathlib import Path
from urllib.request import urlopen, Request
from opencc import OpenCC

# ========== 資料來源 ==========

SOURCE_URL = (
    "https://github.com/bond-lab/cow/"
    "releases/download/v1.1/cow-1.1.tar.xz"
)

LICENSE_URL = (
    "https://raw.githubusercontent.com/"
    "bond-lab/cow/v1.1/docs/LICENSE"
)

EXPECTED_SHA256 = (
    "93e9357dda50a38ce626904c2229479"
    "afa177df74d9c504aebfeba06ff2f241e"
)

OUTPUT = (
    Path(__file__).resolve().parent.parent
    / "data"
    / "entertainment"
    / "grammar"
    / "corpus"
)

POS_MAP = {
    "n": "nouns",
    "v": "verbs",
    "a": "adjectives",
    "s": "adjectives",
    "r": "adverbs"
}

converter = OpenCC("s2twp.json")


# ========== 下載資料 ==========

def download(url):

    request = Request(
        url,
        headers={"User-Agent": "Academic-Disputes-Walker"}
    )

    with urlopen(request, timeout=120) as response:
        return response.read()


# ========== 解析資料 ==========

def main():

    print("[ CORPUS ] 正在下載 COW 1.1")

    archive = download(SOURCE_URL)

    checksum = hashlib.sha256(archive).hexdigest()

    if checksum != EXPECTED_SHA256:
        raise ValueError("詞庫 SHA256 驗證失敗")

    with tarfile.open(
        fileobj=io.BytesIO(archive),
        mode="r:xz"
    ) as tar:

        files = [
            f for f in tar.getmembers()
            if f.isfile() and f.name.endswith(".xml")
        ]

        if len(files) != 1:
            raise ValueError("無法確認詞庫 XML 檔案")

        with tar.extractfile(files[0]) as xml:
            root = ET.parse(xml).getroot()

    print("[ CORPUS ] XML 解析完成")

    pools = {
        name: {}
        for name in set(POS_MAP.values())
    }

    # ========== 詞彙分類 ==========

    for entry in root.iter("LexicalEntry"):

        lemma = entry.find("Lemma")

        if lemma is None:
            continue

        word = lemma.get("writtenForm", "").strip()
        pos = lemma.get("partOfSpeech")

        category = POS_MAP.get(pos)

        if not category or not word:
            continue

        word = converter.convert(word)

        # 保留一至八字的中文詞彙
        if not re.fullmatch(
            r"[\u3400-\u4dbf\u4e00-\u9fff]{1,8}",
            word
        ):
            continue

        synsets = {
            sense.get("synset")
            for sense in entry.findall("Sense")
            if sense.get("synset")
        }

        if not synsets:
            continue

        pools[category].setdefault(
            word, set()
        ).update(synsets)

    # ========== 驗證資料 ==========

    if any(not pool for pool in pools.values()):
        raise ValueError("詞彙分類結果不完整")

    license_data = download(LICENSE_URL)

    OUTPUT.mkdir(parents=True, exist_ok=True)

    counts = {}

    for category, pool in sorted(pools.items()):

        result = [
            {
                "word": word,
                "synsets": sorted(synsets)
            }
            for word, synsets in sorted(pool.items())
        ]

        output_file = OUTPUT / f"{category}.json"

        output_file.write_text(
            json.dumps(
                result,
                ensure_ascii=False,
                separators=(",", ":")
            ),
            encoding="utf-8"
        )

        counts[category] = len(result)

        print(
            f"[ CORPUS ] {category}: "
            f"{len(result)} 個詞彙"
        )

    # ========== 授權與來源 ==========

    (OUTPUT / "LICENSE-COW.txt").write_bytes(
        license_data
    )

    metadata = {
        "source": "Chinese Open Wordnet",
        "version": "1.1",
        "url": SOURCE_URL,
        "sha256": checksum,
        "license": "LICENSE-COW.txt",
        "conversion": "OpenCC s2twp",
        "modifications": [
            "Traditional Chinese conversion",
            "Part-of-speech classification",
            "Word length filtering",
            "Deduplication"
        ],
        "counts": counts
    }

    (OUTPUT / "sources.json").write_text(
        json.dumps(
            metadata,
            ensure_ascii=False,
            indent=2
        ),
        encoding="utf-8"
    )

    print("[ CORPUS ] 詞庫建置完成")


if __name__ == "__main__":
    main()
