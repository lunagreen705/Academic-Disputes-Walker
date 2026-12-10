
import hashlib
import io
import json
import tarfile
import xml.etree.ElementTree as ET

from collections import defaultdict

from importCorpus import (
    OUTPUT,
    SOURCE_URL,
    EXPECTED_SHA256,
    download
)

# ========== 英文語意詞網 ==========

OMW_URL = (
    "https://github.com/omwn/omw-data/"
    "releases/download/v2.0/omw-en-2.0.tar.xz"
)

OMW_SHA256 = (
    "0e09dfb7f096bc3f10b9de68ffecf13839"
    "fa22ae46fd9b227cec890d204ca1dc"
)

OMW_LICENSE_URL = (
    "https://raw.githubusercontent.com/"
    "omwn/omw-data/v2.0/wns/eng/LICENSE"
)

# WordNet 3.0 語意分類入口
CATEGORY_ROOTS = {
    "items": ["00021939-n"],
    "places": ["00027167-n"],
    "animals": ["00015388-n"],
    "concepts": ["00002137-n"],
    "phenomena": ["11408559-n"]
}


# ========== XML 工具 ==========

def tag_name(element):
    return element.tag.rsplit("}", 1)[-1]


def read_archive(url, expected_sha256):

    archive = download(url)

    actual = hashlib.sha256(archive).hexdigest()

    if actual != expected_sha256:
        raise ValueError("詞網 SHA256 驗證失敗")

    with tarfile.open(
        fileobj=io.BytesIO(archive),
        mode="r:xz"
    ) as tar:

        files = [
            f for f in tar.getmembers()
            if f.isfile() and f.name.endswith(".xml")
        ]

        if len(files) != 1:
            raise ValueError("無法確認詞網 XML")

        with tar.extractfile(files[0]) as xml:
            return ET.parse(xml).getroot()


def read_synsets(root):

    return {
        element.get("id"): element
        for element in root.iter()
        if tag_name(element) == "Synset"
        and element.get("id")
        and element.get("partOfSpeech") == "n"
    }


def get_ili(element):

    ili = element.get("ili", "")

    if ili.startswith("i") and ili[1:].isdigit():
        return ili

    return None


# ========== 建立上下位關係 ==========

def build_graph(synsets):

    children = defaultdict(set)

    for synset_id, element in synsets.items():

        for relation in element:

            if tag_name(relation) != "SynsetRelation":
                continue

            target = relation.get("target")
            relation_type = relation.get("relType")

            if target not in synsets:
                continue

            if relation_type in (
                "hyponym",
                "instance_hyponym"
            ):
                children[synset_id].add(target)

            elif relation_type in (
                "hypernym",
                "instance_hypernym"
            ):
                children[target].add(synset_id)

    return children


# ========== 尋找分類根節點 ==========

def find_root(synsets, offset):

    matches = [
        synset_id
        for synset_id in synsets
        if synset_id.endswith("-" + offset)
        or synset_id == offset
    ]

    if len(matches) != 1:
        raise ValueError(
            f"無法確認分類根節點：{offset}"
        )

    return matches[0]


# ========== 遞迴取得所有下位概念 ==========

def collect_descendants(root_id, children):

    visited = set()
    pending = [root_id]

    while pending:

        current = pending.pop()

        if current in visited:
            continue

        visited.add(current)

        pending.extend(
            children.get(current, ())
        )

    return visited


# ========== 主程式 ==========

def main():

    print("[ SEMANTIC ] 讀取中文詞庫")

    nouns = json.loads(
        (OUTPUT / "nouns.json").read_text(
            encoding="utf-8"
        )
    )

    print("[ SEMANTIC ] 載入中文語意識別碼")

    chinese_root = read_archive(
        SOURCE_URL,
        EXPECTED_SHA256
    )

    chinese_synsets = read_synsets(
        chinese_root
    )

    chinese_ili = {
        synset_id: get_ili(element)
        for synset_id, element
        in chinese_synsets.items()
    }

    del chinese_synsets
    del chinese_root

    print("[ SEMANTIC ] 下載英文語意詞網")

    english_root = read_archive(
        OMW_URL,
        OMW_SHA256
    )

    english_synsets = read_synsets(
        english_root
    )

    children = build_graph(english_synsets)

    categories = {}

    for category, offsets in CATEGORY_ROOTS.items():

        category_ilis = set()

        for offset in offsets:

            root_id = find_root(
                english_synsets,
                offset
            )

            descendants = collect_descendants(
                root_id,
                children
            )

            for synset_id in descendants:

                ili = get_ili(
                    english_synsets[synset_id]
                )

                if ili:
                    category_ilis.add(ili)

        # 將英文語意分類對應至中文詞彙

        words = set()

        for entry in nouns:

            if any(
                chinese_ili.get(synset_id)
                in category_ilis

                for synset_id
                in entry["synsets"]
            ):
                words.add(entry["word"])

        if not words:
            raise ValueError(
                f"分類結果為空：{category}"
            )

        categories[category] = sorted(words)

        print(
            f"[ SEMANTIC ] {category}: "
            f"{len(words)} 個詞彙"
        )

    license_data = download(OMW_LICENSE_URL)

    # ========== 輸出分類資料 ==========

    (OUTPUT / "categories.json").write_text(
        json.dumps(
            categories,
            ensure_ascii=False,
            separators=(",", ":")
        ),
        encoding="utf-8"
    )

    (OUTPUT / "LICENSE-OMW.txt").write_bytes(
        license_data
    )

    metadata = {
        "source": "OMW English WordNet",
        "version": "2.0",
        "wordnetVersion": "3.0",
        "url": OMW_URL,
        "sha256": OMW_SHA256,
        "license": "LICENSE-OMW.txt",
        "method": "ILI mapping and hyponym traversal",
        "roots": CATEGORY_ROOTS,
        "counts": {
            name: len(words)
            for name, words
            in categories.items()
        }
    }

    (OUTPUT / "semantic-sources.json").write_text(
        json.dumps(
            metadata,
            ensure_ascii=False,
            indent=2
        ),
        encoding="utf-8"
    )

    print("[ SEMANTIC ] 語意分類完成")


if __name__ == "__main__":
    main()
