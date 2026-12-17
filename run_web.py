"""Launch the PitWall Tempo FastAPI + interactive web studio on http://127.0.0.1:8000."""

from __future__ import annotations

import uvicorn


def main() -> None:
    uvicorn.run("src.app:app", host="127.0.0.1", port=8000, reload=False)


if __name__ == "__main__":
    main()
