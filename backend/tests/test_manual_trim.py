"""Cutting by hand: a clip made from a part of the source the user marked, and a trim that can be undone."""
import json

from app import cuts, pipeline, textmode
from tests.test_extend import TRANSCRIPT
from tests.test_render import client, clip_entry, fixture_video, make_job  # noqa: F401 (the client fixture)


def job_with_source(folders, seconds=10):
    job, folder = make_job(folders[0], clip_entry())
    fixture_video(folder / "source.mp4", seconds=seconds)
    (folder / "transcript.json").write_text(json.dumps(TRANSCRIPT))
    return job, folder


def put_range(client, job, start, end):
    m = client.get(f"/api/jobs/{job}/clips/1/manifest").json()
    m["clip"] = {"start": start, "end": end}
    return client.put(f"/api/jobs/{job}/clips/1/manifest", json=m)


# ---------------------------------------------------------------- a clip marked by hand

def test_a_manual_clip_is_cut_exactly_where_chosen_and_added_to_the_project(client, folders):
    job, folder = job_with_source(folders)
    r = client.post(f"/api/jobs/{job}/clips/manual", json={"start": 2.6, "end": 4.5, "title": "My bit"})
    assert r.status_code == 200, r.text
    clip = r.json()
    assert clip["id"] == 2 and clip["title"] == "My bit" and clip["edit"]["mode"] == "manual"
    assert clip["cut"]["cut_start"] == 2.6 and clip["cut"]["cut_end"] == 4.5     # no padding added

    m = client.get(f"/api/jobs/{job}/clips/2/manifest").json()
    assert m["clip"] == {"start": 2.6, "end": 4.5}
    words = m["text"]["captions"]["words"]
    assert [w["text"] for w in words] == ["new", "world.", "again"]           # only what was said in that part
    assert abs(words[0]["start"] - 0.1) < 0.02                                # counted from the clip's start

    video = folder / "clip_2.mp4"
    assert video.exists() and abs(cuts.probe_duration(video) - 1.9) < 0.15  # a real 1.9 s video
    listed = client.get(f"/api/jobs/{job}/clips").json()["clips"]
    assert [c["id"] for c in listed] == [1, 2]                                # clip 1 is still there
    assert listed[0]["version"] == 0


def test_a_manual_clip_without_trusted_speech_keeps_the_name_you_gave_it(client, folders, monkeypatch):
    job, folder = job_with_source(folders)
    monkeypatch.setattr(pipeline, "_text_quality", lambda *a: {     # as on real footage Whisper did not hear
        "verdict": sorted(textmode.UNTRUSTED)[0], "reasons": ["No speech was found in this clip."]})
    r = client.post(f"/api/jobs/{job}/clips/manual", json={"start": 5.0, "end": 8.0, "title": "Mine"})
    assert r.status_code == 200, r.text
    clip = r.json()
    assert clip["text"]["mode"] != "captions"              # nothing was said there: no captions invented
    assert clip["title"] == "Mine"                         # but your own name is not from the transcript


def test_manual_clip_choices_that_cannot_work_are_refused(client, folders):
    job, folder = job_with_source(folders)
    too_short = client.post(f"/api/jobs/{job}/clips/manual", json={"start": 2.0, "end": 2.5})
    assert too_short.status_code == 400 and "at least 1 second" in too_short.text
    backwards = client.post(f"/api/jobs/{job}/clips/manual", json={"start": 4.0, "end": 3.0})
    assert backwards.status_code == 400
    assert client.post("/api/jobs/0000000000/clips/manual", json={"start": 0, "end": 3}).status_code == 404


def test_a_manual_clip_past_the_end_stops_at_the_end_of_the_source(client, folders):
    job, folder = job_with_source(folders, seconds=5)
    r = client.post(f"/api/jobs/{job}/clips/manual", json={"start": 3.0, "end": 60})
    assert r.status_code == 200, r.text
    assert client.get(f"/api/jobs/{job}/clips/2/manifest").json()["clip"]["end"] <= 5.01


def test_a_video_that_was_not_analysed_cannot_get_a_manual_clip(client, folders):
    job, folder = make_job(folders[0], clip_entry())                          # no transcript.json
    r = client.post(f"/api/jobs/{job}/clips/manual", json={"start": 0.0, "end": 2.0})
    assert r.status_code == 400 and "not been analysed" in r.text


def test_a_manual_clip_waits_its_turn_when_another_video_is_processing(client, folders):
    job, folder = job_with_source(folders)
    pipeline.heavy_job_lock.acquire()
    try:
        r = client.post(f"/api/jobs/{job}/clips/manual", json={"start": 0.0, "end": 2.0})
    finally:
        pipeline.heavy_job_lock.release()
    assert r.status_code == 409


def test_the_original_video_can_be_watched_and_its_length_is_known(client, folders):
    job, folder = job_with_source(folders, seconds=6)
    r = client.get(f"/api/jobs/{job}/source.mp4", headers={"Range": "bytes=0-99"})
    assert r.status_code == 206 and len(r.content) == 100                    # the page can seek in it
    assert abs(client.get(f"/api/jobs/{job}/clips/1/manifest").json()["source_seconds"] - 6.0) < 0.1


# ---------------------------------------------------------------- a trim that can be undone

def test_a_trimmed_start_can_be_dragged_back_and_its_captions_return(client, folders):
    job, folder = job_with_source(folders)
    assert put_range(client, job, 1.0, 2.6).status_code == 200
    m = client.get(f"/api/jobs/{job}/clips/1/manifest").json()
    assert [w["text"] for w in m["text"]["captions"]["words"]] == ["brave"]   # "hello" was trimmed away

    r = put_range(client, job, 0.0, 2.6)                                      # undo the trim
    assert r.status_code == 200, r.text
    m = client.get(f"/api/jobs/{job}/clips/1/manifest").json()
    assert m["clip"] == {"start": 0.0, "end": 2.6} and m["segments"] == [{"start": 0.0, "end": 2.6}]
    words = m["text"]["captions"]["words"]
    assert [w["text"] for w in words] == ["hello", "brave"]
    assert abs(words[0]["start"] - 0.4) < 0.02 and abs(words[1]["start"] - 1.0) < 0.02
    assert abs(cuts.probe_duration(folder / "clip_1.mp4") - 2.6) < 0.15


def test_a_clip_can_grow_past_its_first_cut_up_to_the_end_of_the_source(client, folders):
    job, folder = job_with_source(folders, seconds=6)
    r = put_range(client, job, 0.0, 4.6)
    assert r.status_code == 200, r.text
    m = client.get(f"/api/jobs/{job}/clips/1/manifest").json()
    assert [w["text"] for w in m["text"]["captions"]["words"]] == ["hello", "brave", "new", "world.", "again"]
    past = put_range(client, job, 0.0, 9.0)
    assert past.status_code == 400 and "past the end" in past.text


def test_corrected_caption_words_stay_corrected_when_a_trim_is_undone(client, folders):
    job, folder = job_with_source(folders)
    assert put_range(client, job, 0.0, 2.0).status_code == 200
    fixed = client.post(f"/api/jobs/{job}/clips/1/captions", json={"preset": None, "style": {}, "words": ["Hello", "brave"]})
    assert fixed.status_code == 200, fixed.text
    assert put_range(client, job, 0.0, 3.2).status_code == 200
    words = client.get(f"/api/jobs/{job}/clips/1/manifest").json()["text"]["captions"]["words"]
    assert [w["text"] for w in words] == ["Hello", "brave", "new"]


def test_growing_keeps_a_cut_out_middle_and_extends_only_the_edge_part():
    before, after = {"start": 1.0, "end": 5.0}, {"start": 0.0, "end": 6.0}
    parts = [{"start": 1.0, "end": 2.0}, {"start": 3.0, "end": 5.0}]
    assert pipeline._grow_segments(parts, before, after) == [{"start": 0.0, "end": 2.0}, {"start": 3.0, "end": 6.0}]
    # the old start itself was cut out: the footage that came back is a part of its own, played first
    edge_cut = [{"start": 1.5, "end": 5.0}]
    assert pipeline._grow_segments(edge_cut, before, {"start": 0.0, "end": 5.0}) == [
        {"start": 0.0, "end": 1.0}, {"start": 1.5, "end": 5.0}]
    # an undo sends the parts it had before, which already reach the old edges: nothing is added
    undo = [{"start": 0.0, "end": 2.0}, {"start": 3.0, "end": 6.0}]
    assert pipeline._grow_segments(undo, before, after) == undo


def test_undo_of_a_trim_with_its_old_parts_puts_the_video_back(client, folders):
    """What the timeline's Undo sends: the range AND the parts from before the trim."""
    job, folder = job_with_source(folders)
    before = client.get(f"/api/jobs/{job}/clips/1/manifest").json()
    assert put_range(client, job, 0.8, 2.0).status_code == 200
    m = client.get(f"/api/jobs/{job}/clips/1/manifest").json()
    m["clip"], m["segments"] = before["clip"], before["segments"]
    r = client.put(f"/api/jobs/{job}/clips/1/manifest", json=m)
    assert r.status_code == 200, r.text
    after = client.get(f"/api/jobs/{job}/clips/1/manifest").json()
    assert after["clip"] == before["clip"] and after["segments"] == before["segments"]
    assert [w["text"] for w in after["text"]["captions"]["words"]] == ["hello", "brave"]
