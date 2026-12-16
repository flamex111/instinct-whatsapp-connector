#!/usr/bin/env python3
"""Small tests for connector.py — run: python3 test_connector.py"""
import connector


def test_extract_text_messages():
    updates = {"messages": [
        {"from": "u1", "id": "m1", "type": "text", "text": {"body": "hello"}},
        {"from": "u1", "id": "m2", "type": "image", "image": {"id": "x"}},
        {"from": "u1", "id": "m3", "type": "text", "text": {"body": "  "}},
    ]}
    got = list(connector.extract_text_messages(updates))
    assert got == [("u1", "m1", "hello")], got
    assert list(connector.extract_text_messages(None)) == []


def test_echo_backend():
    b = connector.EchoBackend()
    assert "Instinct" in b.reply("hi there")
    assert "booking" in b.reply("book a cab").lower()
    assert "remind me" in b.reply("remind me tomorrow")


def test_instinct_stub_fails_loudly_without_url():
    import os
    os.environ.pop("INSTINCT_API_URL", None)
    try:
        connector.InstinctBackend().reply("hello")
        raise AssertionError("stub should raise without INSTINCT_API_URL")
    except RuntimeError as e:
        assert "stub" in str(e)


def test_client_requires_key():
    try:
        connector.WhatsAppAgentClient("")
        raise AssertionError("empty key should raise")
    except ValueError:
        pass


if __name__ == "__main__":
    test_extract_text_messages()
    test_echo_backend()
    test_instinct_stub_fails_loudly_without_url()
    test_client_requires_key()
    print("All 4 tests passed.")
