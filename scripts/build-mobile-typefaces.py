"""Build licensed offline fonts shared by the mobile web and Android reader."""

from pathlib import Path
from shutil import copyfile
from concurrent.futures import ProcessPoolExecutor
import argparse

from fontTools import subset
from fontTools.ttLib import TTFont


ROOT = Path(__file__).resolve().parents[1]
DESKTOP = ROOT / 'src/renderer/public/typefaces'
OUTPUT = ROOT / 'mobile/typefaces'


def common_characters():
    chars = set(range(0x20, 0x250)) | set(range(0x2000, 0x2070)) | set(range(0x3000, 0x3040))
    chars.update(range(0xFF00, 0xFFF0))
    # The common Chinese repertoire covers the UI and most reading excerpts. The system draws any other glyphs.
    for lead in range(0xA1, 0xF8):
        for trail in range(0xA1, 0xFF):
            chars.update(map(ord, bytes((lead, trail)).decode('gb2312', errors='ignore')))
    for path in (ROOT / 'mobile/index.html', ROOT / 'android-app/app/src/main/java/com/jensenyao/cspaper/LegacyReader.java'):
        chars.update(map(ord, path.read_text(encoding='utf-8')))
    return chars


def save_font(original, target, family, chars, *, style='Regular'):
    font = TTFont(original, recalcTimestamp=False)
    options = subset.Options()
    options.name_IDs = ['*']
    subsetter = subset.Subsetter(options=options)
    subsetter.populate(unicodes=chars)
    subsetter.subset(font)
    # Modified CJK fonts use distinct family names to respect reserved upstream names.
    family_key = family.replace(' ', '')
    names = {1: family, 2: style, 3: f'{family_key}-{style}', 4: f'{family} {style}',
             6: f'{family_key}-{style}', 16: family, 17: style, 18: f'{family} {style}',
             20: f'{family_key}-{style}', 21: family, 22: style, 25: family_key}
    for record in font['name'].names:
        if record.nameID in names:
            record.string = names[record.nameID]
    if 'CFF ' in font:
        cff = font['CFF '].cff
        top = cff.topDictIndex[0]
        original_name = cff.fontNames[0]
        cff.fontNames[0] = names[6]
        top.FamilyName = names[1]
        top.FullName = names[4]
        # CID fonts also give their per-glyph dictionaries PostScript names.
        for item in getattr(top, 'FDArray', ()):
            name = getattr(item, 'FontName', '')
            if name.startswith(original_name + '-'):
                item.FontName = names[6] + name[len(original_name):]
    font.flavor = 'woff2' if target.suffix == '.woff2' else None
    font.save(target)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('upstream', type=Path, help='Directory with the upstream Adobe static OTFs, Tinos TTFs and Tinos OFL.txt')
    args = parser.parse_args()
    OUTPUT.mkdir(parents=True, exist_ok=True)
    chars = common_characters()
    latin = set(range(0x20, 0x250)) | set(range(0x370, 0x530)) | set(range(0x1E00, 0x2070))
    builds = [
        (DESKTOP / 'SourceHanSansCN-VF.ttf.woff2', 'mobile-sans-vf.woff2', 'Sans', chars, 'Regular'),
        (DESKTOP / 'SourceHanSerifCN-VF.ttf.woff2', 'mobile-song-vf.woff2', 'Song', chars, 'Regular'),
        (args.upstream / 'SourceHanSansSC-Regular.otf', 'mobile-sans.otf', 'Sans', chars, 'Regular'),
        (args.upstream / 'SourceHanSansSC-Medium.otf', 'mobile-sans-strong.otf', 'Sans', chars, 'Medium'),
        (args.upstream / 'SourceHanSerifSC-SemiBold.otf', 'mobile-song.otf', 'Song', chars, 'Semibold'),
        (DESKTOP / 'reading-kai.woff2', 'mobile-kai.ttf', 'Kai', chars, 'Regular'),
        (args.upstream / 'Tinos-Regular.ttf', 'mobile-times.ttf', 'Times', latin, 'Regular'),
        (args.upstream / 'Tinos-Bold.ttf', 'mobile-times-strong.ttf', 'Times', latin, 'Bold'),
    ]
    with ProcessPoolExecutor(max_workers=4) as pool:
        output = [pool.submit(save_font, original, OUTPUT / filename, 'CSPaper Mobile ' + family, glyphs, style=style)
                  for original, filename, family, glyphs, style in builds]
        for result in output:
            result.result()
    for license_name in ('source-han-sans-OFL.txt', 'source-han-serif-OFL.txt', 'wenkai-OFL.txt'):
        copyfile(DESKTOP / license_name, OUTPUT / license_name)
    copyfile(args.upstream / 'OFL.txt', OUTPUT / 'tinos-OFL.txt')


if __name__ == '__main__':
    main()
