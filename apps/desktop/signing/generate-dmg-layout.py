"""Regenerate the checked-in Finder layout; requires ds-store==1.3.3 only for regeneration."""
from pathlib import Path
from ds_store import DSStore

with DSStore.open(str(Path(__file__).with_name("dmg-layout.dsstore")), "w+") as layout:
    layout["."]["vSrn"] = ("long", 1)
    layout["."]["icvl"] = ("type", b"icnv")
    layout["."]["bwsp"] = {
        "WindowBounds": "{{160, 160}, {560, 340}}",
        "ShowToolbar": False, "ShowSidebar": False, "ShowStatusBar": False,
        "ShowPathbar": False, "ShowTabView": False,
    }
    layout["."]["icvp"] = {
        "viewOptionsVersion": 1, "arrangeBy": "none", "iconSize": 128.0,
        "textSize": 14.0, "labelOnBottom": True, "showIconPreview": True,
        "showItemInfo": False, "gridSpacing": 100.0,
        "gridOffsetX": 0.0, "gridOffsetY": 0.0, "backgroundType": 1,
        "backgroundColorRed": 0.973, "backgroundColorGreen": 0.969,
        "backgroundColorBlue": 0.945,
    }
    layout["Colophon.app"]["Iloc"] = (140, 160)
    layout["Applications"]["Iloc"] = (420, 160)
