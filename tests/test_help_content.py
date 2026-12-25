"""Справка витрины не отстаёт от меню: у каждого раздела есть статья, картинки на месте,
«Показать на странице» указывает на существующие вкладки и элементы."""

import re
from pathlib import Path

DOCS = Path(__file__).resolve().parent.parent / "docs"
AUTH = (DOCS / "shared" / "auth.js").read_text(encoding="utf-8")
HELP = (DOCS / "shared" / "help-content.js").read_text(encoding="utf-8")
SHARED_JS = "".join(p.read_text(encoding="utf-8") for p in (DOCS / "shared").glob("*.js"))


def nav_items():
    block = AUTH[AUTH.index("const NAV_GROUPS") :]
    block = block[: block.index("];") + 2]
    for m in re.finditer(r"\{ id: \"([^\"]+)\"[^\n]*\}", block):
        yield m.group(1), "soon: true" in m.group(0)


def articles():
    """[(id, need, page, тело статьи)] — статьи идут с отступом 6 пробелов: `      id: "…"`."""
    parts = re.split(r"\n      id: \"", HELP)[1:]
    out = []
    for p in parts:
        aid = p[: p.index('"')]
        need = re.search(r"\n      need: (null|\"([^\"]+)\")", p)
        page = re.search(r"\n      page: \"([^\"]*)\"", p)
        out.append((aid, need.group(2) if need else None, page.group(1) if page else None, p))
    return out


def page_source(page):
    if page is None:
        return SHARED_JS
    folder = DOCS / page if page else DOCS
    text = "".join(f.read_text(encoding="utf-8") for f in folder.glob("*.html"))
    text += "".join(f.read_text(encoding="utf-8") for f in folder.glob("*.js"))
    return text + SHARED_JS


def test_every_menu_section_has_article():
    needs = {need for _, need, _, _ in articles()}
    missing = [nid for nid, soon in nav_items() if not soon and nid not in needs]
    assert not missing, f"нет статьи справки для разделов меню: {missing}"


def test_article_ids_unique():
    ids = [a for a, _, _, _ in articles()]
    assert len(ids) == len(set(ids))


def test_screenshots_exist():
    names = re.findall(r"shot\(\"([^\"]+)\"", HELP)
    assert names, "в справке нет ни одного скриншота"
    missing = [n for n in names if not (DOCS / "shared" / "help" / "img" / f"{n}.webp").is_file()]
    assert not missing, f"нет картинок (node scripts/help-shots/shoot.mjs): {missing}"


def test_show_targets_exist():
    show_re = re.compile(
        r"\{ label: \"[^\"]+\"(?:, page: \"(?P<page>[^\"]*)\")?(?:, tab: \"(?P<tab>[^\"]+)\")?, "
        r"selector: (?P<q>[\"'])(?P<sel>.+?)(?P=q) \}"
    )
    problems = []
    for aid, _, apage, body in articles():
        for m in show_re.finditer(body):
            page = m.group("page") if m.group("page") is not None else apage
            src = page_source(page)
            tab = m.group("tab")
            if tab and not re.search(rf"data-[a-z]*tab=\\?[\"']{re.escape(tab)}\\?[\"']", src):
                problems.append(f"{aid}: нет вкладки {tab} на странице {page!r}")
            first = re.match(r"[#.]?[\w-]+|\[[^\]]+\]", m.group("sel")).group(0)
            if first.startswith("#"):
                ok = re.search(rf"id=\\?[\"']{re.escape(first[1:])}\\?[\"']|[\"'`]{re.escape(first)}[\"'`\s]", src)
            elif first.startswith("."):
                ok = re.search(rf"[\"'\s]{re.escape(first[1:])}[\"'\s]", src)
            else:
                ok = first.strip("[]").split("=")[0] in src
            if not ok:
                problems.append(f"{aid}: не найден элемент {m.group('sel')!r} на странице {page!r}")
    assert not problems, "\n".join(problems)
