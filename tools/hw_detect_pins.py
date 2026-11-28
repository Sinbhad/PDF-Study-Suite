"""Pinned open-licensed real-world images for the Handwriting Detection Benchmark Corpus.

Every entry under DETECT_PINS points to an open-access real image over HTTPS from an allow-listed
host (Wikimedia Commons or Internet Archive), pinned by exact byte count and SHA-256, and
partitioned into writer- and source-disjoint train and eval splits across four page classes:
  - handwritten: modern notebooks, whiteboards, lab sheets, cursive/pencil notes
  - mixed: scanned pages combining typeset print and human handwriting
  - printed: clean scanned typeset books, 2-column journals, tables, and equations (zero handwriting)
  - negative: non-text diagrams, schematics, charts, photographs, and blank ruled/grid paper
"""
import re
import urllib.parse

ALLOWED_HOSTS = (
    "iiif.archive.org",
    "archive.org",
    "upload.wikimedia.org",
    "commons.wikimedia.org",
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
ALLOWED_CLASSES = ("handwritten", "mixed", "printed", "negative")
ALLOWED_SPLITS = ("train", "eval")
USER_AGENT = "pdf-study-suite-hw-detect-corpus/1.0 (+https://github.com/Sinbhad/PDF-Study-Suite)"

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


DETECT_PINS = [
    {
        "file": "hw-01-carlquist-field-notebook.jpg",
        "page_class": "handwritten",
        "has_handwriting": True,
        "split": "train",
        "url": "https://upload.wikimedia.org/wikipedia/commons/c/c0/%28Sherwin_Carlquist_field_notebook_from_1962_expedition_to_Australia%29_-_DPLA_-_acbee71ae66ba157fdba1cc3f0717b5c_%28page_1%29.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original",
        "source_page": "https://commons.wikimedia.org/wiki/File:(Sherwin_Carlquist_field_notebook_from_1962_expedition_to_Australia)_-_DPLA_-_acbee71ae66ba157fdba1cc3f0717b5c_(page_1).jpg",
        "author": "Sherwin Carlquist (1962 expedition field notebook, DPLA / Commons)",
        "writer_id": "sherwin-carlquist",
        "source_id": "commons-dpla-carlquist-1962-p1",
        "license_id": "CC-BY-4.0",
        "license_url": "https://creativecommons.org/licenses/by/4.0/",
        "license_note": "CC BY 4.0 per source metadata",
        "bytes": 259478,
        "sha256": "9474599637340496287f9da366174528f087af0c1a1616038a5e5263cf0d7576",
    },
    {
        "file": "hw-02-whiteboard-transformer.jpg",
        "page_class": "handwritten",
        "has_handwriting": True,
        "split": "train",
        "url": "https://upload.wikimedia.org/wikipedia/commons/f/f3/Brightened-1-whiteboard_%281%29.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original",
        "source_page": "https://commons.wikimedia.org/wiki/File:Brightened-1-whiteboard_(1).jpg",
        "author": "Wikimedia Commons contributor (CC0 whiteboard physics notes)",
        "writer_id": "whiteboard-physics-se",
        "source_id": "commons-brightened-1-whiteboard",
        "license_id": "CC0-1.0",
        "license_url": "https://creativecommons.org/publicdomain/zero/1.0/",
        "license_note": "CC0 per source metadata",
        "bytes": 715335,
        "sha256": "3907a97bab26dfbb406139d3b861b9f9b52e7c42b62d093338323de6a7fe814e",
    },
    {
        "file": "hw-03-rocket-lab-logbook.jpg",
        "page_class": "handwritten",
        "has_handwriting": True,
        "split": "train",
        "url": "https://upload.wikimedia.org/wikipedia/commons/4/49/Logbook_Entry_for_the_Rocket_Laboratory_facility_%28ps-01176%29.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original",
        "source_page": "https://commons.wikimedia.org/wiki/File:Logbook_Entry_for_the_Rocket_Laboratory_facility_(ps-01176).jpg",
        "author": "NASA / NACA Lewis Research Center (1954-1956 Rocket Lab logbook)",
        "writer_id": "nasa-lewis-rocket-lab",
        "source_id": "commons-nasa-ps-01176",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public domain per source metadata",
        "bytes": 2045782,
        "sha256": "5e4ea5ebadd8d8ba69085a67c3c32357aa4b07923083d759c80cbdd8fbe7342f",
    },
    {
        "file": "hw-04-hopper-cursive-letter.jpg",
        "page_class": "handwritten",
        "has_handwriting": True,
        "split": "train",
        "url": "https://upload.wikimedia.org/wikipedia/commons/b/be/9009-letter_from_James_Hopper_to_Judge_Ben_B_Lindsey.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original",
        "source_page": "https://commons.wikimedia.org/wiki/File:9009-letter_from_James_Hopper_to_Judge_Ben_B_Lindsey.jpg",
        "author": "James Hopper (letter to Judge Ben B. Lindsey, Commons)",
        "writer_id": "james-hopper",
        "source_id": "commons-hopper-lindsey-9009",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public domain per source metadata",
        "bytes": 941091,
        "sha256": "eb7d655e95a11a044f0108ca8fe7d9a7a09043b7f0d94eab900f6cef4e5f3983",
    },
    {
        "file": "hw-05-lindbergh-flight-log.jpg",
        "page_class": "handwritten",
        "has_handwriting": True,
        "split": "train",
        "url": "https://upload.wikimedia.org/wikipedia/commons/a/a0/Charles_Lindbergh_Logbook%2C_Logbook_of_Planes_Tested%2C_page_141.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original",
        "source_page": "https://commons.wikimedia.org/wiki/File:Charles_Lindbergh_Logbook,_Logbook_of_Planes_Tested,_page_141.jpg",
        "author": "Charles A. Lindbergh (April 8, 1929 flight test logbook p. 141)",
        "writer_id": "charles-lindbergh",
        "source_id": "commons-lindbergh-logbook-p141",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public domain per source metadata",
        "bytes": 1011828,
        "sha256": "6fd3ec6d070166116cedf9debfb020ad568470ab655df53124f284ed88bd2297",
    },
    {
        "file": "hw-06-computer-arch-whiteboard.jpg",
        "page_class": "handwritten",
        "has_handwriting": True,
        "split": "eval",
        "url": "https://upload.wikimedia.org/wikipedia/commons/5/5c/Board1.JPG?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original",
        "source_page": "https://commons.wikimedia.org/wiki/File:Board1.JPG",
        "author": "Wikimedia Commons contributor (PD Computer Architecture whiteboard)",
        "writer_id": "cs-arch-whiteboard-author",
        "source_id": "commons-board1-rob",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public domain per source metadata",
        "bytes": 2352769,
        "sha256": "acbde9c971cc46cf013157df78c1240924aede4f162e942591d3d12a897db67c",
    },
    {
        "file": "hw-07-bredig-chemistry-notes.jpg",
        "page_class": "handwritten",
        "has_handwriting": True,
        "split": "eval",
        "url": "https://thumb.wikimedia.org/wikipedia/commons/thumb/6/6d/Max_Bredig%27s_handwritten_Curriculum_Vitae_-_DPLA_-_cb1302140526fabca7dbd9bd60513cbd_%28page_1%29.jpg/1920px-Max_Bredig%27s_handwritten_Curriculum_Vitae_-_DPLA_-_cb1302140526fabca7dbd9bd60513cbd_%28page_1%29.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail",
        "source_page": "https://commons.wikimedia.org/wiki/File:Max_Bredig%27s_handwritten_Curriculum_Vitae_-_DPLA_-_cb1302140526fabca7dbd9bd60513cbd_(page_1).jpg",
        "author": "Max-Albert Bredig (1926 chemistry CV notes, Science History Inst. / Commons)",
        "writer_id": "max-albert-bredig",
        "source_id": "commons-dpla-bredig-cv-p1",
        "license_id": "CC-BY-4.0",
        "license_url": "https://creativecommons.org/licenses/by/4.0/",
        "license_note": "CC BY 4.0 per source metadata",
        "bytes": 1308734,
        "sha256": "7e100b038e52dc18b50bd261447727400183673877d97b611939a57d1e90ca0a",
    },
    {
        "file": "hw-08-moilanen-faint-pencil.jpg",
        "page_class": "handwritten",
        "has_handwriting": True,
        "split": "eval",
        "url": "https://upload.wikimedia.org/wikipedia/commons/d/dd/A_note_by_Jahvetti_Moilanen_1922.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original",
        "source_page": "https://commons.wikimedia.org/wiki/File:A_note_by_Jahvetti_Moilanen_1922.jpg",
        "author": "Jahvetti Moilanen (1922 faint pencil note, Commons)",
        "writer_id": "jahvetti-moilanen",
        "source_id": "commons-moilanen-1922",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public domain per source metadata",
        "bytes": 403858,
        "sha256": "a2785f883a954d0796af985c00184e4e886005a5492a78688621673cc43e2764",
    },
    {
        "file": "mixed-01-apollo11-flight-plan.jpg",
        "page_class": "mixed",
        "has_handwriting": True,
        "split": "train",
        "url": "https://upload.wikimedia.org/wikipedia/commons/3/30/Apollo_11_Flight_Plan.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original",
        "source_page": "https://commons.wikimedia.org/wiki/File:Apollo_11_Flight_Plan.jpg",
        "author": "NASA Apollo 11 Flight Plan with handwritten note by Buzz Aldrin (1969)",
        "writer_id": "buzz-aldrin-apollo11",
        "source_id": "commons-apollo11-flight-plan",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public domain per source metadata",
        "bytes": 744418,
        "sha256": "4eea05f05c808b7f6322e738b7f0761f956880146e279bc38569cf0cf6c8dc33",
    },
    {
        "file": "mixed-02-seattle-hat-letterhead.jpg",
        "page_class": "mixed",
        "has_handwriting": True,
        "split": "train",
        "url": "https://upload.wikimedia.org/wikipedia/commons/6/65/Seattle_Hat_Factory_letter%2C_May_9%2C_1903_%28MOHAI_11887%29.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original",
        "source_page": "https://commons.wikimedia.org/wiki/File:Seattle_Hat_Factory_letter,_May_9,_1903_(MOHAI_11887).jpg",
        "author": "Seattle Hat Factory (May 9, 1903, MOHAI 11887 / Commons)",
        "writer_id": "seattle-hat-factory",
        "source_id": "commons-mohai-11887",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public domain per source metadata",
        "bytes": 79375,
        "sha256": "9199f45ea2e3cb23c5005721f2077180e21a668f69b2e0bb5ed8f82ec998884a",
    },
    {
        "file": "mixed-03-pt109-navy-logbook.jpg",
        "page_class": "mixed",
        "has_handwriting": True,
        "split": "train",
        "url": "https://upload.wikimedia.org/wikipedia/commons/1/1e/PT-109_Logbook_Entry_April_17%2C_1943_-_DPLA_-_e3263102140833caa1be5ba45778d8ed.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original",
        "source_page": "https://commons.wikimedia.org/wiki/File:PT-109_Logbook_Entry_April_17,_1943_-_DPLA_-_e3263102140833caa1be5ba45778d8ed.jpg",
        "author": "US Navy PT-109 Logbook (April 17, 1943, JFK Library / DPLA / Commons)",
        "writer_id": "usn-pt109-officer",
        "source_id": "commons-dpla-pt109-1943-04-17",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public domain per source metadata",
        "bytes": 2013477,
        "sha256": "662e1c28e146522019aff9e133aada5646c30ce60952cec2e5cb9240f731465c",
    },
    {
        "file": "mixed-04-census-1920-form.jpg",
        "page_class": "mixed",
        "has_handwriting": True,
        "split": "train",
        "url": "https://thumb.wikimedia.org/wikipedia/commons/thumb/e/e4/Alabama-_CALHOUN_County%2C_Enumeration_District_14%2C_Sheet_No._9B_-_DPLA_-_af5874567fc9b75ad85918c628e67283.jpg/1920px-Alabama-_CALHOUN_County%2C_Enumeration_District_14%2C_Sheet_No._9B_-_DPLA_-_af5874567fc9b75ad85918c628e67283.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail",
        "source_page": "https://commons.wikimedia.org/wiki/File:Alabama-_CALHOUN_County,_Enumeration_District_14,_Sheet_No._9B_-_DPLA_-_af5874567fc9b75ad85918c628e67283.jpg",
        "author": "US Bureau of the Census (1920 Calhoun County AL Sheet 9B, NARA / Commons)",
        "writer_id": "us-census-calhoun-1920",
        "source_id": "commons-dpla-census-1920-al-9b",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public domain per source metadata",
        "bytes": 668098,
        "sha256": "e7b405a90c716c86fbb619c0768332228a3ca312695bdd40d5fc349a68389e2d",
    },
    {
        "file": "mixed-05-kielzman-index-card.jpg",
        "page_class": "mixed",
        "has_handwriting": True,
        "split": "train",
        "url": "https://upload.wikimedia.org/wikipedia/commons/a/a7/%28Wisconsin%29_Kielzman%2C_Gustav_-_9th_Infantry%2C_Company_E_-_DPLA_-_6a65b45cb6e41a1fef9121580185198c.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original",
        "source_page": "https://commons.wikimedia.org/wiki/File:(Wisconsin)_Kielzman,_Gustav_-_9th_Infantry,_Company_E_-_DPLA_-_6a65b45cb6e41a1fef9121580185198c.jpg",
        "author": "US War Department Military Reference Card (Gustav Kielzman, DPLA / Commons)",
        "writer_id": "us-war-dept-clerk-wi",
        "source_id": "commons-dpla-kielzman-9th-wi",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public domain per source metadata",
        "bytes": 514014,
        "sha256": "339955bd99590a93efd7c17f5078b6a0386fa9229f2e06b32e5f5eb4029578b3",
    },
    {
        "file": "mixed-06-canadian-math-homework.jpg",
        "page_class": "mixed",
        "has_handwriting": True,
        "split": "eval",
        "url": "https://upload.wikimedia.org/wikipedia/commons/f/f7/Canadian_homework_example.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original",
        "source_page": "https://commons.wikimedia.org/wiki/File:Canadian_homework_example.jpg",
        "author": "Wikimedia Commons contributor (CC0 modern Pre-Calculus 10 homework)",
        "writer_id": "canadian-student-cc0",
        "source_id": "commons-canadian-homework-example",
        "license_id": "CC0-1.0",
        "license_url": "https://creativecommons.org/publicdomain/zero/1.0/",
        "license_note": "CC0 per source metadata",
        "bytes": 1965378,
        "sha256": "21a493b1caa526dd357acd473dfa8e733777b606adda8de2cdb1142718a6afaf",
    },
    {
        "file": "mixed-07-puerto-rico-form.jpg",
        "page_class": "mixed",
        "has_handwriting": True,
        "split": "eval",
        "url": "https://upload.wikimedia.org/wikipedia/commons/d/d4/Application_Form_for_Certificate_of_Puerto_Rican_Citizenship.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original",
        "source_page": "https://commons.wikimedia.org/wiki/File:Application_Form_for_Certificate_of_Puerto_Rican_Citizenship.jpg",
        "author": "Commonwealth of Puerto Rico Dept. of State (2007 form with handwritten notes)",
        "writer_id": "pr-citizenship-applicant",
        "source_id": "commons-pr-citizenship-form-2007",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public domain per source metadata",
        "bytes": 833488,
        "sha256": "4be12b1ad50bd42ce9c12447857c4703dfd17affbd8eb7a90c6ef4a16d139db5",
    },
    {
        "file": "mixed-08-wa-chong-letterhead.jpg",
        "page_class": "mixed",
        "has_handwriting": True,
        "split": "eval",
        "url": "https://upload.wikimedia.org/wikipedia/commons/d/df/Wa_Chong_Company_letter%2C_April_20%2C_1909_%28MOHAI_11878%29.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original",
        "source_page": "https://commons.wikimedia.org/wiki/File:Wa_Chong_Company_letter,_April_20,_1909_(MOHAI_11878).jpg",
        "author": "Wa Chong Company (April 20, 1909, MOHAI 11878 / Commons)",
        "writer_id": "wa-chong-co",
        "source_id": "commons-mohai-11878",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public domain per source metadata",
        "bytes": 107924,
        "sha256": "e911095807b1f1f0cd7275492cf3414461c742a816722bb597f1a7831bb6f687",
    },
    {
        "file": "printed-01-osgood-calculus-eq.jpg",
        "page_class": "printed",
        "has_handwriting": False,
        "split": "train",
        "url": "https://iiif.archive.org/iiif/osgoodcalculus00osgorich$45/full/1200,/0/default.jpg",
        "source_page": "https://archive.org/details/osgoodcalculus00osgorich/page/n45",
        "author": "William Fogg Osgood (1909, Differential & Integral Calculus, IA)",
        "writer_id": "william-fogg-osgood",
        "source_id": "ia-osgoodcalculus00osgorich-n45",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public Domain per source metadata",
        "bytes": 365498,
        "sha256": "0cd7672c309b820aab103e84256ca636b1106726362006123352d1a31d8fe598",
    },
    {
        "file": "printed-02-ontario-physics-fig.jpg",
        "page_class": "printed",
        "has_handwriting": False,
        "split": "train",
        "url": "https://iiif.archive.org/iiif/ontariohig17west00mercuoft$60/full/1200,/0/default.jpg",
        "source_page": "https://archive.org/details/ontariohig17west00mercuoft/page/n60",
        "author": "F. W. Merchant & C. A. Chant (1917, Ontario High School Physics, IA)",
        "writer_id": "merchant-and-chant",
        "source_id": "ia-ontariohig17west00mercuoft-n60",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public Domain per source metadata",
        "bytes": 469591,
        "sha256": "2c909bc1f453592fb0b57fc1b87ebbb0ff3304e4808bf7a515c84e32a420038e",
    },
    {
        "file": "printed-03-nys-medicine-2col.jpg",
        "page_class": "printed",
        "has_handwriting": False,
        "split": "train",
        "url": "https://iiif.archive.org/iiif/b33452805$12/full/1200,/0/default.jpg",
        "source_page": "https://archive.org/details/b33452805/page/n12",
        "author": "Harlow Brooks & H. R. Mixell (1911, NY State Journal of Medicine, IA)",
        "writer_id": "brooks-and-mixell-nysjm",
        "source_id": "ia-b33452805-n12",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public Domain per source metadata",
        "bytes": 430325,
        "sha256": "ad151756228f60364ec58fa7c5b60e317119dc0df3aa43c8137505be6458a215",
    },
    {
        "file": "printed-04-logarithm-table.png",
        "page_class": "printed",
        "has_handwriting": False,
        "split": "train",
        "url": "https://upload.wikimedia.org/wikipedia/commons/3/31/Logarithmen.png?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail_unscaled",
        "source_page": "https://commons.wikimedia.org/wiki/File:Logarithmen.png",
        "author": "Historical mathematical logarithm table scan (PD, Wikimedia Commons)",
        "writer_id": "logarithm-table-printer",
        "source_id": "commons-logarithmen-png",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public domain per source metadata",
        "bytes": 4026937,
        "sha256": "96e3d24f036fd6b026964c63366f9bdacec7f551d3e181e9e34a031de5904b1d",
    },
    {
        "file": "printed-05-apollo11-plan-clean.jpg",
        "page_class": "printed",
        "has_handwriting": False,
        "split": "train",
        "url": "https://upload.wikimedia.org/wikipedia/commons/0/04/Apollo_11_Flight_Plan_Photocopies_of_Materials_-_NARA_-_117677443_%28page_12%29.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original",
        "source_page": "https://commons.wikimedia.org/wiki/File:Apollo_11_Flight_Plan_Photocopies_of_Materials_-_NARA_-_117677443_(page_12).jpg",
        "author": "NASA MSC Flight Planning Branch (July 1, 1969, Apollo 11 Flight Plan p. 3-8)",
        "writer_id": "nasa-flight-planning-branch",
        "source_id": "commons-nara-117677443-p12",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public domain per source metadata",
        "bytes": 581578,
        "sha256": "2176c3e8208bb25a21ffa46c87411f9ca3f0f92e57d71a273d8586ce1923d2fd",
    },
    {
        "file": "printed-06-bryan-thermo-eq.jpg",
        "page_class": "printed",
        "has_handwriting": False,
        "split": "eval",
        "url": "https://iiif.archive.org/iiif/ost-physics-thermodynamicsin00bryauoft$40/full/1200,/0/default.jpg",
        "source_page": "https://archive.org/details/ost-physics-thermodynamicsin00bryauoft/page/n40",
        "author": "George Hartley Bryan (1907, Thermodynamics, IA)",
        "writer_id": "george-hartley-bryan",
        "source_id": "ia-ost-physics-thermodynamicsin00bryauoft-n40",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public Domain per source metadata",
        "bytes": 299527,
        "sha256": "0ac0ec4cfe316c2581a3ebf0f993cc5db3195a47c570d1c7fd7dba2b773a4f17",
    },
    {
        "file": "printed-07-botany-journal-bw.jpg",
        "page_class": "printed",
        "has_handwriting": False,
        "split": "eval",
        "url": "https://iiif.archive.org/iiif/dli.ernet.230927$40/full/1200,/0/default.jpg",
        "source_page": "https://archive.org/details/dli.ernet.230927/page/n40",
        "author": "Journal of Botany British and Foreign (1902, IA)",
        "writer_id": "journal-of-botany-1902",
        "source_id": "ia-dli-ernet-230927-n40",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public Domain per source metadata",
        "bytes": 447978,
        "sha256": "e1f58e98c87262d214535b3bdb7baa25eab2eccbf2807a4895734e2d193695e7",
    },
    {
        "file": "printed-08-mining-physics-table.jpg",
        "page_class": "printed",
        "has_handwriting": False,
        "split": "eval",
        "url": "https://iiif.archive.org/iiif/ost-chemistry-miningphysicsch00whituoft$55/full/1200,/0/default.jpg",
        "source_page": "https://archive.org/details/ost-chemistry-miningphysicsch00whituoft/page/n55",
        "author": "J. W. Whitaker (1921, Mining Physics and Chemistry, IA)",
        "writer_id": "j-w-whitaker",
        "source_id": "ia-ost-chemistry-miningphysicsch00whituoft-n55",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public Domain per source metadata",
        "bytes": 376106,
        "sha256": "125fa142801c29441eb53d935816e6c2b2734ddbd14dd7a91eb53049ec76c12a",
    },
    {
        "file": "neg-01-engineering-grid-paper.png",
        "page_class": "negative",
        "has_handwriting": False,
        "split": "train",
        "url": "https://thumb.wikimedia.org/wikipedia/commons/thumb/3/3a/Engineering_paper_with_ruler_%28cropped_scan%29.png/1920px-Engineering_paper_with_ruler_%28cropped_scan%29.png?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail",
        "source_page": "https://commons.wikimedia.org/wiki/File:Engineering_paper_with_ruler_(cropped_scan).png",
        "author": "Wikimedia Commons contributor (CC0 blank engineering grid paper)",
        "writer_id": "eng-paper-cc0",
        "source_id": "commons-engineering-paper-ruler",
        "license_id": "CC0-1.0",
        "license_url": "https://creativecommons.org/publicdomain/zero/1.0/",
        "license_note": "CC0 per source metadata",
        "bytes": 4555843,
        "sha256": "907828a7fd9d2fab4fbe81fa195aed78fb96791ecf8cdd369990109e98504006",
    },
    {
        "file": "neg-02-blank-ruled-notebook.jpg",
        "page_class": "negative",
        "has_handwriting": False,
        "split": "train",
        "url": "https://upload.wikimedia.org/wikipedia/commons/f/fc/Vihko.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original",
        "source_page": "https://commons.wikimedia.org/wiki/File:Vihko.jpg",
        "author": "Wikimedia Commons contributor (PD blank ruled notebook)",
        "writer_id": "vihko-ruled-pd",
        "source_id": "commons-vihko-jpg",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public domain per source metadata",
        "bytes": 714904,
        "sha256": "6a948db6c404a64b9637cf320f25403b829796c7a2878943868fec357a81c52b",
    },
    {
        "file": "neg-03-circuit-schematic-hf.jpg",
        "page_class": "negative",
        "has_handwriting": False,
        "split": "train",
        "url": "https://upload.wikimedia.org/wikipedia/commons/7/74/AAB_Koket_Schaltbild_01.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original",
        "source_page": "https://commons.wikimedia.org/wiki/File:AAB_Koket_Schaltbild_01.jpg",
        "author": "Wikimedia Commons contributor (PD HF generator circuit schematic)",
        "writer_id": "aab-koket-schematic",
        "source_id": "commons-aab-koket-schaltbild-01",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public domain per source metadata",
        "bytes": 658426,
        "sha256": "6634b48375f8394eaca9558adc75dbc9b452f7431be8f089bf20f589d8b2c5dd",
    },
    {
        "file": "neg-04-exoplanet-scatter.png",
        "page_class": "negative",
        "has_handwriting": False,
        "split": "train",
        "url": "https://upload.wikimedia.org/wikipedia/commons/2/2c/Exoplanet_Mass-Radius_Scatter_Super-Earth.png?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original",
        "source_page": "https://commons.wikimedia.org/wiki/File:Exoplanet_Mass-Radius_Scatter_Super-Earth.png",
        "author": "Wikimedia Commons contributor (PD exoplanet mass-radius scatter plot)",
        "writer_id": "exoplanet-scatter-pd",
        "source_id": "commons-exoplanet-mass-radius-scatter",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public domain per source metadata",
        "bytes": 71050,
        "sha256": "f6d50eb43baec759c0551a49b208b8763a5a7479bb83d35ec2b7c608787d39c4",
    },
    {
        "file": "neg-05-pie-chart.png",
        "page_class": "negative",
        "has_handwriting": False,
        "split": "train",
        "url": "https://upload.wikimedia.org/wikipedia/commons/4/43/Pie_chart_of_century_high_school%2C_santa_ana_california.png?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original",
        "source_page": "https://commons.wikimedia.org/wiki/File:Pie_chart_of_century_high_school,_santa_ana_california.png",
        "author": "Wikimedia Commons contributor (CC0 pie chart)",
        "writer_id": "century-hs-pie-cc0",
        "source_id": "commons-pie-chart-century-hs",
        "license_id": "CC0-1.0",
        "license_url": "https://creativecommons.org/publicdomain/zero/1.0/",
        "license_note": "CC0 per source metadata",
        "bytes": 54325,
        "sha256": "f8b9596357fddb2116f41be47a6391e7d9a4a4c5d3ce74d4efb34bd17e9879e2",
    },
    {
        "file": "neg-06-yosemite-landscape.jpg",
        "page_class": "negative",
        "has_handwriting": False,
        "split": "train",
        "url": "https://upload.wikimedia.org/wikipedia/commons/9/91/Yosemite_meadows_2004-09-04.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original",
        "source_page": "https://commons.wikimedia.org/wiki/File:Yosemite_meadows_2004-09-04.jpg",
        "author": "Wikimedia Commons contributor (PD Yosemite meadows photograph)",
        "writer_id": "yosemite-meadows-pd",
        "source_id": "commons-yosemite-meadows-2004",
        "license_id": "PD",
        "license_url": "",
        "license_note": "Public domain per source metadata",
        "bytes": 1575413,
        "sha256": "9207458d1804c01aac6a50ef2bb5cefb2089d3c4614680360ae19b7b46c382c4",
    },
    {
        "file": "neg-07-blank-graph-book.jpg",
        "page_class": "negative",
        "has_handwriting": False,
        "split": "eval",
        "url": "https://upload.wikimedia.org/wikipedia/commons/8/84/Graph-ruled_composition_book%2C_4_squares_per_inch%2C_80_pages.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original",
        "source_page": "https://commons.wikimedia.org/wiki/File:Graph-ruled_composition_book,_4_squares_per_inch,_80_pages.jpg",
        "author": "Wikimedia Commons contributor (CC0 blank graph-ruled composition books)",
        "writer_id": "graph-comp-book-cc0",
        "source_id": "commons-graph-ruled-composition-book",
        "license_id": "CC0-1.0",
        "license_url": "https://creativecommons.org/publicdomain/zero/1.0/",
        "license_note": "CC0 per source metadata",
        "bytes": 1551707,
        "sha256": "98fa27465e50d57469cb090fb99fcc8e4135724cc1f3090c720e9e4e6b1da0f9",
    },
    {
        "file": "neg-08-opamp-circuit-schematic.jpg",
        "page_class": "negative",
        "has_handwriting": False,
        "split": "eval",
        "url": "https://upload.wikimedia.org/wikipedia/commons/c/cc/A-An-approximate-circuit-diagram-and-b-the-simulation-result-of-frequency-characteristic-in-the-input-and-the-output-vol.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original",
        "source_page": "https://commons.wikimedia.org/wiki/File:A-An-approximate-circuit-diagram-and-b-the-simulation-result-of-frequency-characteristic-in-the-input-and-the-output-vol.jpg",
        "author": "Wikimedia Commons / Hindawi contributor (CC-BY-4.0 op-amp circuit schematic)",
        "writer_id": "opamp-circuit-ccby4",
        "source_id": "commons-approx-circuit-diagram-tl084",
        "license_id": "CC-BY-4.0",
        "license_url": "https://creativecommons.org/licenses/by/4.0/",
        "license_note": "CC BY 4.0 per source metadata",
        "bytes": 80106,
        "sha256": "7f7ab052ecd92a3f857161c69e81d11bc85741a8eb4831441a2732bab79f2644",
    },
    {
        "file": "neg-09-protoplanetary-scatter.jpg",
        "page_class": "negative",
        "has_handwriting": False,
        "split": "eval",
        "url": "https://upload.wikimedia.org/wikipedia/commons/6/67/Protoplanetary_disk_radius_vs._solid_mass_scatter_plot.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original",
        "source_page": "https://commons.wikimedia.org/wiki/File:Protoplanetary_disk_radius_vs._solid_mass_scatter_plot.jpg",
        "author": "Wikimedia Commons contributor (CC-BY-4.0 protoplanetary disk scatter plot)",
        "writer_id": "protoplanetary-scatter-ccby4",
        "source_id": "commons-protoplanetary-disk-scatter",
        "license_id": "CC-BY-4.0",
        "license_url": "https://creativecommons.org/licenses/by/4.0/",
        "license_note": "CC BY 4.0 per source metadata",
        "bytes": 299079,
        "sha256": "6c9489202e7a4f659d20c19fe605b857879fd42b846428f855aaa481920cc9be",
    },
    {
        "file": "neg-10-campus-aerial-photo.jpg",
        "page_class": "negative",
        "has_handwriting": False,
        "split": "eval",
        "url": "https://thumb.wikimedia.org/wikipedia/commons/thumb/2/24/Aerial_of_the_University_of_Tennessee_Knoxville_campus_near_downtown_Knoxville_1.jpg/1920px-Aerial_of_the_University_of_Tennessee_Knoxville_campus_near_downtown_Knoxville_1.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail",
        "source_page": "https://commons.wikimedia.org/wiki/File:Aerial_of_the_University_of_Tennessee_Knoxville_campus_near_downtown_Knoxville_1.jpg",
        "author": "Wikimedia Commons contributor (CC-BY-4.0 UT Knoxville aerial campus photograph)",
        "writer_id": "ut-knoxville-aerial-ccby4",
        "source_id": "commons-ut-knoxville-aerial-1",
        "license_id": "CC-BY-4.0",
        "license_url": "https://creativecommons.org/licenses/by/4.0/",
        "license_note": "CC BY 4.0 per source metadata",
        "bytes": 1011811,
        "sha256": "0a151da01c1a607ce12cf213f8ed8feb2239634a2d90f7472a5c4723a27c9ddd",
    },
]


def audit_pins(pins=DETECT_PINS):
    """Validate pin metadata, allowlists, label consistency, and strict train/eval disjointness."""
    errors = []
    if not isinstance(pins, (list, tuple)) or not pins:
        return ["DETECT_PINS must be a non-empty sequence"]

    seen_files = set()
    seen_hashes = set()
    split_sets = {
        "train": {"writer_id": set(), "source_id": set(), "file": set(), "sha256": set()},
        "eval": {"writer_id": set(), "source_id": set(), "file": set(), "sha256": set()},
    }
    class_sets = {
        c: {
            "train": {"writer_id": set(), "source_id": set(), "file": set(), "sha256": set()},
            "eval": {"writer_id": set(), "source_id": set(), "file": set(), "sha256": set()},
        }
        for c in ALLOWED_CLASSES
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

        pclass = pin.get("page_class")
        if pclass not in ALLOWED_CLASSES:
            errors.append(f"{tag}: invalid page_class {pclass!r}")

        has_hw = pin.get("has_handwriting")
        if not isinstance(has_hw, bool):
            errors.append(f"{tag}: has_handwriting must be bool")
        elif pclass in ALLOWED_CLASSES and has_hw != (pclass in ("handwritten", "mixed")):
            errors.append(f"{tag}: has_handwriting={has_hw} disagrees with page_class={pclass!r}")

        split = pin.get("split")
        if split not in ALLOWED_SPLITS:
            errors.append(f"{tag}: invalid split {split!r}")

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
            for field, val in (("writer_id", writer_id), ("source_id", source_id), ("file", fname), ("sha256", digest)):
                if val:
                    split_sets[split][field].add(val)
                    if pclass in class_sets:
                        class_sets[pclass][split][field].add(val)

    for field in ("writer_id", "source_id", "file", "sha256"):
        overlap = sorted(split_sets["train"][field] & split_sets["eval"][field])
        if overlap:
            errors.append(f"global train/eval overlap on {field}: {', '.join(overlap)}")

    for pclass in ALLOWED_CLASSES:
        for field in ("writer_id", "source_id", "file", "sha256"):
            overlap = sorted(class_sets[pclass]["train"][field] & class_sets[pclass]["eval"][field])
            if overlap:
                errors.append(f"{pclass} train/eval overlap on {field}: {', '.join(overlap)}")

    return errors
