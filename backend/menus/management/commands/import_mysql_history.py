import json
import subprocess

from django.core.management.base import BaseCommand
from django.utils.dateparse import parse_datetime

from menus.models import Recognition

MYSQL = "/opt/homebrew/opt/mysql@8.0/bin/mysql"


class Command(BaseCommand):
    help = "Copy existing MySQL recognition history into PostgreSQL."

    def handle(self, *args, **options):
        if Recognition.objects.exists():
            self.stdout.write("PostgreSQL already has recognition records; skipped.")
            return
        listing = subprocess.check_output(
            [MYSQL, "-uroot", "--default-character-set=utf8mb4", "menu_translator", "-N", "-e",
             "SELECT id FROM recognitions ORDER BY id"],
            text=True,
        )
        copied = 0
        for line in listing.splitlines():
            record_id = line.strip()
            if not record_id:
                continue
            meta = subprocess.check_output(
                [MYSQL, "-uroot", "--default-character-set=utf8mb4", "menu_translator", "-N", "-e",
                 f"SELECT created_at, mode, model_name, preset, status, call_id, title, item_count, fx_json, result_json FROM recognitions WHERE id={int(record_id)}"],
            )
            # mysql -N separates columns with tabs; JSON may contain tabs only if escaped.
            text = meta.decode("utf-8").rstrip("\n")
            parts = text.split("\t")
            if len(parts) != 10:
                raise RuntimeError(f"unexpected column count for record {record_id}")
            created, mode, model, preset, status, call_id, title, item_count, fx_json, result_json = parts
            image = subprocess.check_output(
                [MYSQL, "-uroot", "--default-character-set=utf8mb4", "--raw", "menu_translator", "-N", "-e",
                 f"SELECT image FROM recognitions WHERE id={int(record_id)}"],
            )
            if image.endswith(b"\n"):
                image = image[:-1]
            record = Recognition(
                mode=mode,
                model_name=model,
                preset=preset,
                status=status,
                call_id=call_id,
                title="" if title == "NULL" else title,
                item_count=int(item_count),
                fx=None if fx_json == "NULL" else json.loads(fx_json),
                result=json.loads(result_json),
                image=image or None,
            )
            record.save()
            parsed = parse_datetime(created.replace(" ", "T"))
            if parsed is not None:
                from datetime import timedelta
                Recognition.objects.filter(pk=record.pk).update(created_at=parsed - timedelta(hours=8))
            copied += 1
        self.stdout.write(f"copied {copied}")
