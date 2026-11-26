"""Pinned English handwriting corpus entries and policy audit helpers.

Every entry under CORPUS_PINS points to an open-access historical or archival
manuscript page in Math, Science, or Business, partitioned into writer- and
source-disjoint train and eval splits.
"""
import re
import urllib.parse

ALLOWED_HOSTS = (
    "iiif.archive.org",
    "archive.org",
    "upload.wikimedia.org",
)
ALLOWED_HOST_SUFFIXES = (".archive.org", ".wikimedia.org")

ALLOWED_LICENSES = (
    "PD",
    "Public Domain Mark 1.0",
    "CC0-1.0",
    "CC-BY-4.0",
    "CC-BY-3.0",
    "MIT",
    "Apache-2.0",
    "BSD-3-Clause",
)
ALLOWED_DOMAINS = ("math", "science", "business")
ALLOWED_SPLITS = ("train", "eval")
REQUIRED_LANG = "en"
USER_AGENT = "pdf-study-suite-hw-corpus/1.0 (+https://github.com/Sinbhad/PDF-Study-Suite)"

_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")


def host_ok(url):
    """Return True when url uses HTTPS and targets an allow-listed host."""
    if not isinstance(url, str) or not url:
        return False
    parsed = urllib.parse.urlparse(url)
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or not host:
        return False
    return host in ALLOWED_HOSTS or any(host.endswith(sfx) for sfx in ALLOWED_HOST_SUFFIXES)


def is_sha256_hex(value):
    """Return True when value is a 64-character lowercase hexadecimal digest."""
    return isinstance(value, str) and bool(_SHA256_RE.match(value))


def safe_filename(name):
    """Return True for a plain single-segment relative file name."""
    if not isinstance(name, str) or not name:
        return False
    if "/" in name or "\\" in name or name in (".", "..") or ".." in name:
        return False
    return True


CORPUS_PINS = [
    # --- Math: train (6 pages, 4 distinct writers) ---
    {
        "file": "math-01-ostrom-practical-questions.jpg",
        "domain": "math",
        "split": "train",
        "lang": "en",
        "url": "https://iiif.archive.org/iiif/ostrom-schoolbook-images$12/full/1600,/0/default.jpg",
        "source_page": "https://archive.org/details/ostrom-schoolbook-images/page/n12",
        "author": "John Pawling Ostrom & Barent Hiram Ostrom (1816, Historic Huguenot St. / IA)",
        "writer_id": "ostrom",
        "source_id": "ia-ostrom-schoolbook-images",
        "license_id": "CC-BY-4.0",
        "license_url": "https://creativecommons.org/licenses/by/4.0/",
        "license_note": "CC-BY-4.0 per Internet Archive item metadata",
        "bytes": 596697,
        "sha256": "d77cf3c5cdf81e935bc92349e682f71cfc7406b3c08b4f61fbed09b6e17f60e5",
    },
    {
        "file": "math-02-ostrom-proportion-problems.jpg",
        "domain": "math",
        "split": "train",
        "lang": "en",
        "url": "https://iiif.archive.org/iiif/ostrom-schoolbook-images$30/full/1600,/0/default.jpg",
        "source_page": "https://archive.org/details/ostrom-schoolbook-images/page/n30",
        "author": "John Pawling Ostrom & Barent Hiram Ostrom (1816, Historic Huguenot St. / IA)",
        "writer_id": "ostrom",
        "source_id": "ia-ostrom-schoolbook-images",
        "license_id": "CC-BY-4.0",
        "license_url": "https://creativecommons.org/licenses/by/4.0/",
        "license_note": "CC-BY-4.0 per Internet Archive item metadata",
        "bytes": 602842,
        "sha256": "27718284b795cab39333a32b0f99c293d1d624f045498e038bd9d180be972322",
    },
    {
        "file": "math-03-locke-algebra-formulas.jpg",
        "domain": "math",
        "split": "train",
        "lang": "en",
        "url": "https://iiif.archive.org/iiif/notesonteaching00lock$12/full/1600,/0/default.jpg",
        "source_page": "https://archive.org/details/notesonteaching00lock/page/n12",
        "author": "L. Leland Locke (c. 1910, Grove City College / IA)",
        "writer_id": "l-leland-locke",
        "source_id": "ia-notesonteaching00lock",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public Domain (Internet Archive: no longer under copyright)",
        "bytes": 589391,
        "sha256": "9a810ab22d894fcdcfceaa19388917520eb10d1652c8d1d545f30075d0a5ba49",
    },
    {
        "file": "math-04-locke-trilinear-coords.jpg",
        "domain": "math",
        "split": "train",
        "lang": "en",
        "url": "https://iiif.archive.org/iiif/analyticgeometr00lock$15/full/1600,/0/default.jpg",
        "source_page": "https://archive.org/details/analyticgeometr00lock/page/n15",
        "author": "L. Leland Locke (1897, Grove City College / IA)",
        "writer_id": "l-leland-locke",
        "source_id": "ia-analyticgeometr00lock",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public Domain (Internet Archive: no longer under copyright)",
        "bytes": 746050,
        "sha256": "a129118b78e43b2453d261b26b99eb2533395db28affeac65f1972ef0f289754",
    },
    {
        "file": "math-05-macdougall-geometry-perp.jpg",
        "domain": "math",
        "split": "train",
        "lang": "en",
        "url": "https://iiif.archive.org/iiif/Surveyingfieldn00Macd$12/full/1600,/0/default.jpg",
        "source_page": "https://archive.org/details/Surveyingfieldn00Macd/page/n12",
        "author": "D. Th. Macdougall (1899, Grove City College / IA)",
        "writer_id": "d-th-macdougall",
        "source_id": "ia-Surveyingfieldn00Macd",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public Domain (Internet Archive: no longer under copyright)",
        "bytes": 331822,
        "sha256": "ebdb08a32c5c6c29ee3fc7a4a1f8e2f9cfc575072f8f239e37e221e1942e9f03",
    },
    {
        "file": "math-06-walker-plane-geometry.jpg",
        "domain": "math",
        "split": "train",
        "lang": "en",
        "url": "https://iiif.archive.org/iiif/elementsgeometr00walk$12/full/1600,/0/default.jpg",
        "source_page": "https://archive.org/details/elementsgeometr00walk/page/n12",
        "author": "George Walker (1807, IA)",
        "writer_id": "george-walker",
        "source_id": "ia-elementsgeometr00walk",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public Domain (Internet Archive: no longer under copyright)",
        "bytes": 303101,
        "sha256": "8162f0d6ed0ee9e2a8f2640d08c7d9bed0287fae35cecceb804d97de780820f5",
    },
    # --- Math: eval (3 pages, 3 distinct held-out writers) ---
    {
        "file": "math-07-hutchinson-complex-integrals.jpg",
        "domain": "math",
        "split": "eval",
        "lang": "en",
        "url": "https://iiif.archive.org/iiif/Functiontheory00Hutc$12/full/1600,/0/default.jpg",
        "source_page": "https://archive.org/details/Functiontheory00Hutc/page/n12",
        "author": "John Irwin Hutchinson (1904, Cornell Univ. / IA)",
        "writer_id": "john-irwin-hutchinson",
        "source_id": "ia-Functiontheory00Hutc",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public Domain (Internet Archive: no longer under copyright)",
        "bytes": 400040,
        "sha256": "277b2152850f73c08f2d011ca5eab70d825bb79e4557473d446359474c46967b",
    },
    {
        "file": "math-08-wilson-trigonometry-case1.jpg",
        "domain": "math",
        "split": "eval",
        "lang": "en",
        "url": "https://archive.org/download/trigonometrynav00wils/page/n18_w1600.jpg",
        "source_page": "https://archive.org/details/trigonometrynav00wils/page/n18",
        "author": "William Wilson (1750, IA)",
        "writer_id": "william-wilson",
        "source_id": "ia-trigonometrynav00wils",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public Domain (Internet Archive: no longer under copyright)",
        "bytes": 515050,
        "sha256": "2acdcf2fb5f542233b10e28b00c44cb782a1966e43a5731cb72a1c8051056eca",
    },
    {
        "file": "math-09-simpson-fluxions-pendulum.jpg",
        "domain": "math",
        "split": "eval",
        "lang": "en",
        "url": "https://archive.org/download/papers00simp/page/n4_w1600.jpg",
        "source_page": "https://archive.org/details/papers00simp/page/n4",
        "author": "Thomas Simpson (1748, IA)",
        "writer_id": "thomas-simpson",
        "source_id": "ia-papers00simp",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public Domain (Internet Archive: no longer under copyright)",
        "bytes": 855979,
        "sha256": "08e95c972a150226dec4ebd4c773d0a0201dd77f6020904b6078ba387a28b552",
    },
    # --- Science: train (6 pages, 4 distinct writers) ---
    {
        "file": "science-01-darwin-galapagos-finches.jpg",
        "domain": "science",
        "split": "train",
        "lang": "en",
        "url": "https://upload.wikimedia.org/wikipedia/commons/1/1f/Pages_from_Darwin%27s_notebook_Wellcome_L0003800.jpg",
        "source_page": "https://commons.wikimedia.org/wiki/File:Pages_from_Darwin%27s_notebook_Wellcome_L0003800.jpg",
        "author": "Charles Darwin (Wellcome Collection L0003800)",
        "writer_id": "charles-darwin",
        "source_id": "wellcome-darwin-l0003800",
        "license_id": "CC-BY-4.0",
        "license_url": "https://creativecommons.org/licenses/by/4.0/",
        "license_note": "CC-BY-4.0 per Wellcome Collection / Wikimedia Commons",
        "bytes": 555319,
        "sha256": "3ab6bf9bac6e7ccb8cc6af93330e1096e0e62e25508b7da95d68041795e09ccd",
    },
    {
        "file": "science-02-darwin-evolution-tree.jpg",
        "domain": "science",
        "split": "train",
        "lang": "en",
        "url": "https://upload.wikimedia.org/wikipedia/commons/a/ac/Pages_from_Darwin%27s_notebook_Wellcome_L0003799.jpg",
        "source_page": "https://commons.wikimedia.org/wiki/File:Pages_from_Darwin%27s_notebook_Wellcome_L0003799.jpg",
        "author": "Charles Darwin (Wellcome Collection L0003799)",
        "writer_id": "charles-darwin",
        "source_id": "wellcome-darwin-l0003799",
        "license_id": "CC-BY-4.0",
        "license_url": "https://creativecommons.org/licenses/by/4.0/",
        "license_note": "CC-BY-4.0 per Wellcome Collection / Wikimedia Commons",
        "bytes": 653993,
        "sha256": "ceada1d38184f71e98027f07080bacfbc0dcf63a29b5dedf9db18269a1f7a002",
    },
    {
        "file": "science-03-horsley-neurophysiology-lab.jpg",
        "domain": "science",
        "split": "train",
        "lang": "en",
        "url": "https://upload.wikimedia.org/wikipedia/commons/6/69/Laboratory_notebook_of_experiments_by_Sir_Victor_Horsely._Wellcome_M0016267.jpg",
        "source_page": "https://commons.wikimedia.org/wiki/File:Laboratory_notebook_of_experiments_by_Sir_Victor_Horsely._Wellcome_M0016267.jpg",
        "author": "Sir Victor Horsley (1906, Wellcome Collection M0016267)",
        "writer_id": "victor-horsley",
        "source_id": "wellcome-horsley-m0016267",
        "license_id": "CC-BY-4.0",
        "license_url": "https://creativecommons.org/licenses/by/4.0/",
        "license_note": "CC-BY-4.0 per Wellcome Collection / Wikimedia Commons",
        "bytes": 1642791,
        "sha256": "86b23c83a88bc1131efdd40d93e5eebd9894ceed1e85e1f2a71af697eeafec99",
    },
    {
        "file": "science-04-cist-entomology-notes.jpg",
        "domain": "science",
        "split": "train",
        "lang": "en",
        "url": "https://iiif.archive.org/iiif/jacobcistentomonotecistb$10/full/1600,/0/default.jpg",
        "source_page": "https://archive.org/details/jacobcistentomonotecistb/page/n10",
        "author": "Jacob Cist (1819, BHL / IA)",
        "writer_id": "jacob-cist",
        "source_id": "ia-jacobcistentomonotecistb",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public Domain (BHL / Internet Archive: no longer under copyright)",
        "bytes": 581464,
        "sha256": "e10c2fe127795c54d898d375e6ae30074e6a757fe48349977b5f3c024869efee",
    },
    {
        "file": "science-05-churnside-optics-lenses.jpg",
        "domain": "science",
        "split": "train",
        "lang": "en",
        "url": "https://archive.org/download/handbookpractic00chur/page/n166.jpg",
        "source_page": "https://archive.org/details/handbookpractic00chur/page/n166",
        "author": "John Churnside (1870, IA)",
        "writer_id": "john-churnside",
        "source_id": "ia-handbookpractic00chur",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public Domain (Internet Archive: no longer under copyright)",
        "bytes": 1022051,
        "sha256": "79a2ef15eccec4f0b5198780ae571d10e4e0b4e79c4ccc12d942a702e485c0da",
    },
    {
        "file": "science-06-churnside-electromagnet-chem.jpg",
        "domain": "science",
        "split": "train",
        "lang": "en",
        "url": "https://archive.org/download/handbookpractic00chur/page/n163.jpg",
        "source_page": "https://archive.org/details/handbookpractic00chur/page/n163",
        "author": "John Churnside (1870, IA)",
        "writer_id": "john-churnside",
        "source_id": "ia-handbookpractic00chur",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public Domain (Internet Archive: no longer under copyright)",
        "bytes": 732145,
        "sha256": "9fb9380d3b2acd950c6d7be5c1612b4ab657237fea4ec023fe058442e98d1506",
    },
    # --- Science: eval (3 pages, 3 distinct held-out writers) ---
    {
        "file": "science-07-bell-telephone-notebook.jpg",
        "domain": "science",
        "split": "eval",
        "lang": "en",
        "url": "https://upload.wikimedia.org/wikipedia/commons/0/0c/AGBell_Notebook.jpg",
        "source_page": "https://commons.wikimedia.org/wiki/File:AGBell_Notebook.jpg",
        "author": "Alexander Graham Bell (Mar 10, 1876, LOC / Commons)",
        "writer_id": "alexander-graham-bell",
        "source_id": "commons-agbell-notebook",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public Domain (Library of Congress / Wikimedia Commons)",
        "bytes": 1067257,
        "sha256": "20135916ec807523382716b08b14cd6eaa2dce2db7e1eb66b69beee5be144f36",
    },
    {
        "file": "science-08-newton-alchemical-notes.jpg",
        "domain": "science",
        "split": "eval",
        "lang": "en",
        "url": "https://upload.wikimedia.org/wikipedia/commons/a/a6/Isaac_Newton_alchemical_manuscript_page_AQ17_%282%29.jpg",
        "source_page": "https://commons.wikimedia.org/wiki/File:Isaac_Newton_alchemical_manuscript_page_AQ17_(2).jpg",
        "author": "Isaac Newton (King's College Cambridge / Commons)",
        "writer_id": "isaac-newton",
        "source_id": "commons-newton-aq17",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public Domain (Wikimedia Commons)",
        "bytes": 10238231,
        "sha256": "0a34177ec51dee0a58a02a376dd7abde53cf04544fa18b44400ddbab15d259e6",
    },
    {
        "file": "science-09-aaron-entomology-essay.jpg",
        "domain": "science",
        "split": "eval",
        "lang": "en",
        "url": "https://archive.org/download/notebookcontain00aaro/page/n16.jpg",
        "source_page": "https://archive.org/details/notebookcontain00aaro/page/n16",
        "author": "Carrie Baily Aaron (1889, ANSP / BHL / IA)",
        "writer_id": "carrie-baily-aaron",
        "source_id": "ia-notebookcontain00aaro",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public Domain / No known copyright restrictions (BHL / IA)",
        "bytes": 203855,
        "sha256": "f387a21f7294de6b2de00b6321269949e22e26f6d2dcc7e4e81d15b2e610ec47",
    },
    # --- Business: train (6 pages, 6 distinct writers/firms) ---
    {
        "file": "business-01-folger-d-daybook-1837.jpg",
        "domain": "business",
        "split": "train",
        "lang": "en",
        "url": "https://iiif.archive.org/iiif/ab413$5/full/1600,/0/default.jpg",
        "source_page": "https://archive.org/details/ab413/page/n5",
        "author": "David Folger (1837, Nantucket Hist. Assoc. / IA)",
        "writer_id": "david-folger",
        "source_id": "ia-ab413",
        "license_id": "Public Domain Mark 1.0",
        "license_url": "https://creativecommons.org/publicdomain/mark/1.0/",
        "license_note": "Public Domain Mark 1.0 per Internet Archive item metadata",
        "bytes": 411962,
        "sha256": "bb0dd833372139610e6b7d3b39070b8b53165137a3edc180e6b5ce888254d300",
    },
    {
        "file": "business-02-folger-h-account-book.jpg",
        "domain": "business",
        "split": "train",
        "lang": "en",
        "url": "https://iiif.archive.org/iiif/ab420$5/full/1600,/0/default.jpg",
        "source_page": "https://archive.org/details/ab420/page/n5",
        "author": "Hiram Folger (Nantucket Hist. Assoc. / IA)",
        "writer_id": "hiram-folger",
        "source_id": "ia-ab420",
        "license_id": "Public Domain Mark 1.0",
        "license_url": "https://creativecommons.org/publicdomain/mark/1.0/",
        "license_note": "Public Domain Mark 1.0 per Internet Archive item metadata",
        "bytes": 696221,
        "sha256": "5c0fd5e9f2cf4f0344aed400c3bcdc5ad4a6a9be298994d0338f64afd675e793",
    },
    {
        "file": "business-03-nantucket-ag-society-1856.jpg",
        "domain": "business",
        "split": "train",
        "lang": "en",
        "url": "https://iiif.archive.org/iiif/ab435$5/full/1600,/0/default.jpg",
        "source_page": "https://archive.org/details/ab435/page/n5",
        "author": "Nantucket Agricultural Society (1856, IA)",
        "writer_id": "nantucket-ag-society",
        "source_id": "ia-ab435",
        "license_id": "Public Domain Mark 1.0",
        "license_url": "https://creativecommons.org/publicdomain/mark/1.0/",
        "license_note": "Public Domain Mark 1.0 per Internet Archive item metadata",
        "bytes": 588353,
        "sha256": "53b6f8c75f3af48823ef32382711637be3eb073ebe12644ad75d584954b65d94",
    },
    {
        "file": "business-04-lloyd-boston-ledger-1716.jpg",
        "domain": "business",
        "split": "train",
        "lang": "en",
        "url": "https://archive.org/download/1974-117-box-2-2-sm/page/n5.jpg",
        "source_page": "https://archive.org/details/1974-117-box-2-2-sm/page/n5",
        "author": "Henry Lloyd (1716, Boston / IA)",
        "writer_id": "henry-lloyd",
        "source_id": "ia-1974-117-box-2-2-sm",
        "license_id": "Public Domain Mark 1.0",
        "license_url": "https://creativecommons.org/publicdomain/mark/1.0/",
        "license_note": "Public Domain Mark 1.0 per Internet Archive item metadata",
        "bytes": 490063,
        "sha256": "9f942739d972f40abc5475849307a765607732d257505f1e857d4a8c8b5b3f62",
    },
    {
        "file": "business-05-goodyear-rubber-receipt-1894.jpg",
        "domain": "business",
        "split": "train",
        "lang": "en",
        "url": "https://upload.wikimedia.org/wikipedia/commons/3/31/1894-11-12_Goodyear_India_Rubber_Glove_Manufacturing_Company_receipt.jpg",
        "source_page": "https://commons.wikimedia.org/wiki/File:1894-11-12_Goodyear_India_Rubber_Glove_Manufacturing_Company_receipt.jpg",
        "author": "Goodyear's India Rubber Glove Mfg. Co. (1894, Commons)",
        "writer_id": "goodyear-rubber-glove-co",
        "source_id": "commons-goodyear-receipt-1894",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public Domain (Wikimedia Commons)",
        "bytes": 4769577,
        "sha256": "07ed72a37bd73311b3ee737e429b2ff991531f4580e71d40a6c7fdd4eac09460",
    },
    {
        "file": "business-06-seattle-post-office-1853.jpg",
        "domain": "business",
        "split": "train",
        "lang": "en",
        "url": "https://upload.wikimedia.org/wikipedia/commons/5/52/Account_of_mail_received_at_Seattle%2C_WT_post_office%2C_August-October%2C_1853_%28MOHAI_14702%29.jpg",
        "source_page": "https://commons.wikimedia.org/wiki/File:Account_of_mail_received_at_Seattle,_WT_post_office,_August-October,_1853_(MOHAI_14702).jpg",
        "author": "Seattle Post Office (1853, MOHAI / Commons)",
        "writer_id": "seattle-post-office",
        "source_id": "commons-seattle-po-1853",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public Domain (MOHAI / Wikimedia Commons)",
        "bytes": 107722,
        "sha256": "7e245fcb9367f4de68eae4a4c37c8dc9b88a0d46eca74ac5dc4f4a5fb8752ce5",
    },
    # --- Business: eval (3 pages, 3 distinct held-out writers/firms) ---
    {
        "file": "business-07-starbuck-ledger-1837.jpg",
        "domain": "business",
        "split": "eval",
        "lang": "en",
        "url": "https://iiif.archive.org/iiif/ab473$10/full/1600,/0/default.jpg",
        "source_page": "https://archive.org/details/ab473/page/n10",
        "author": "Joseph Starbuck (1836-1837, Nantucket Hist. Assoc. / IA)",
        "writer_id": "joseph-starbuck",
        "source_id": "ia-ab473",
        "license_id": "Public Domain Mark 1.0",
        "license_url": "https://creativecommons.org/publicdomain/mark/1.0/",
        "license_note": "Public Domain Mark 1.0 per Internet Archive item metadata",
        "bytes": 499601,
        "sha256": "08a8f05e4647a2b15a8a24e51db2d2827db0f6b0be046f813c410d1ad925cfaa",
    },
    {
        "file": "business-08-utah-railway-register-1912.jpg",
        "domain": "business",
        "split": "eval",
        "lang": "en",
        "url": "https://archive.org/download/utah-railway-black-book-register/page/n5.jpg",
        "source_page": "https://archive.org/details/utah-railway-black-book-register/page/n5",
        "author": "Utah Railway Company (1912, IA)",
        "writer_id": "utah-railway-co",
        "source_id": "ia-utah-railway-black-book-register",
        "license_id": "Public Domain Mark 1.0",
        "license_url": "https://creativecommons.org/publicdomain/mark/1.0/",
        "license_note": "Public Domain Mark 1.0 per Internet Archive item metadata",
        "bytes": 389969,
        "sha256": "d2977fcaf71cc963f1b02c682cca3140db8ea364dd3dd9c7698d3797f48109ba",
    },
    {
        "file": "business-09-abbott-holder-receipt-1969.jpg",
        "domain": "business",
        "split": "eval",
        "lang": "en",
        "url": "https://upload.wikimedia.org/wikipedia/commons/6/60/Abbott_and_Holder_receipt_-_21_August_1969.jpg",
        "source_page": "https://commons.wikimedia.org/wiki/File:Abbott_and_Holder_receipt_-_21_August_1969.jpg",
        "author": "Abbott and Holder, London (Aug 21, 1969, Commons)",
        "writer_id": "abbott-and-holder",
        "source_id": "commons-abbott-holder-1969",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public Domain (Wikimedia Commons)",
        "bytes": 833804,
        "sha256": "dbdaf6032da9b3975d90c6be98dbd007896e67bfbd0e39000a722771bdbc6861",
    },
]


def audit_pins(pins=CORPUS_PINS):
    """Validate corpus pin metadata, policy allowlists, and strict train/eval disjointness."""
    errors = []
    if not isinstance(pins, (list, tuple)) or not pins:
        return ["CORPUS_PINS must be a non-empty sequence"]

    seen_files = set()
    seen_hashes = set()
    split_sets = {
        "train": {"writer_id": set(), "source_id": set(), "file": set(), "sha256": set()},
        "eval": {"writer_id": set(), "source_id": set(), "file": set(), "sha256": set()},
    }
    domain_sets = {
        d: {
            "train": {"writer_id": set(), "source_id": set(), "file": set(), "sha256": set()},
            "eval": {"writer_id": set(), "source_id": set(), "file": set(), "sha256": set()},
        }
        for d in ALLOWED_DOMAINS
    }

    for idx, pin in enumerate(pins):
        if not isinstance(pin, dict):
            errors.append(f"pin[{idx}]: entry must be a dict")
            continue
        fname = pin.get("file", "")
        tag = fname or f"pin[{idx}]"
        if not safe_filename(fname):
            errors.append(f"{tag}: invalid file name")
        elif fname in seen_files:
            errors.append(f"{tag}: duplicate file")
        else:
            seen_files.add(fname)

        domain = pin.get("domain")
        if domain not in ALLOWED_DOMAINS:
            errors.append(f"{tag}: invalid domain {domain!r}")

        split = pin.get("split")
        if split not in ALLOWED_SPLITS:
            errors.append(f"{tag}: invalid split {split!r}")

        lang = pin.get("lang")
        if lang != REQUIRED_LANG:
            errors.append(f"{tag}: language must be {REQUIRED_LANG!r}, got {lang!r}")

        url = pin.get("url", "")
        if not host_ok(url):
            errors.append(f"{tag}: disallowed or non-HTTPS url {url!r}")

        source_page = pin.get("source_page", "")
        if not host_ok(source_page):
            errors.append(f"{tag}: disallowed or non-HTTPS source_page {source_page!r}")

        lic = pin.get("license_id")
        if lic not in ALLOWED_LICENSES:
            errors.append(f"{tag}: disallowed license {lic!r}")

        size = pin.get("bytes")
        if not isinstance(size, int) or isinstance(size, bool) or size <= 0:
            errors.append(f"{tag}: invalid byte size {size!r}")

        digest = pin.get("sha256", "")
        if not is_sha256_hex(digest):
            errors.append(f"{tag}: invalid sha256 {digest!r}")
        elif digest in seen_hashes:
            errors.append(f"{tag}: duplicate sha256 {digest}")
        else:
            seen_hashes.add(digest)

        writer_id = pin.get("writer_id", "")
        source_id = pin.get("source_id", "")
        if not isinstance(writer_id, str) or not writer_id.strip():
            errors.append(f"{tag}: missing writer_id")
        if not isinstance(source_id, str) or not source_id.strip():
            errors.append(f"{tag}: missing source_id")

        if split in split_sets:
            if writer_id:
                split_sets[split]["writer_id"].add(writer_id)
            if source_id:
                split_sets[split]["source_id"].add(source_id)
            if fname:
                split_sets[split]["file"].add(fname)
            if digest:
                split_sets[split]["sha256"].add(digest)
            if domain in domain_sets:
                if writer_id:
                    domain_sets[domain][split]["writer_id"].add(writer_id)
                if source_id:
                    domain_sets[domain][split]["source_id"].add(source_id)
                if fname:
                    domain_sets[domain][split]["file"].add(fname)
                if digest:
                    domain_sets[domain][split]["sha256"].add(digest)

    for field in ("writer_id", "source_id", "file", "sha256"):
        overlap = sorted(split_sets["train"][field] & split_sets["eval"][field])
        if overlap:
            errors.append(f"global train/eval overlap on {field}: {', '.join(overlap)}")

    for domain in ALLOWED_DOMAINS:
        for field in ("writer_id", "source_id", "file", "sha256"):
            overlap = sorted(domain_sets[domain]["train"][field] & domain_sets[domain]["eval"][field])
            if overlap:
                errors.append(f"{domain} train/eval overlap on {field}: {', '.join(overlap)}")

    return errors
