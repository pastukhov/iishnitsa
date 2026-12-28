#!/usr/bin/env python3
"""Local-only OpenAI-compatible test fixture. No upstream calls."""
import argparse
import json
import socket
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

MODELS = ['gpt-4o-mini', 'gpt-image-1']
# A valid, small PNG; no external media or credentials.
PNG = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAfElEQVR4nO3awQnDMBAAQdu4NKlqNecCTCAQyCDYeZ4+t9xX5xjj2NmlF/hVAVoBWgHa/elhrfXPPb4x53wPt79AAVoBWgFaAVoBWgFaAVoBWgFaAVoBWgFaAVoBWgFaAVoBWgFaAVoBWgFaAVoB2vYBZx9fsQK0ArTtAx4hiwUZvXquDwAAAABJRU5ErkJggg=='


def event(content=None, finish=None):
    return 'data: ' + json.dumps({'id': 'e2e', 'object': 'chat.completion.chunk', 'choices': [{'index': 0, 'delta': {'content': content} if content is not None else {}, 'finish_reason': finish}]}) + '\n\n'


def user_text(body):
    for message in reversed(body.get('messages', [])):
        if message.get('role') == 'user':
            value = message.get('content', '')
            if isinstance(value, list):
                return ' '.join(x.get('text', '') for x in value if isinstance(x, dict))
            return value
    return ''


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, log):
        super().__init__(address, Handler)
        self.log = log
        self.lock = threading.Lock()
        self.gates = {}

    def record(self, **data):
        with self.lock, self.log.open('a', encoding='utf-8') as file:
            file.write(json.dumps(data, ensure_ascii=False) + '\n')

    def gate(self, name):
        with self.lock:
            return self.gates.setdefault(name, threading.Event())


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def reply(self, body, status=200):
        raw = json.dumps(body).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == '/health':
            self.reply({'ok': True})
        elif path == '/v1/models':
            self.reply({'object': 'list', 'data': [{'id': m, 'object': 'model', 'owned_by': 'mock'} for m in MODELS]})
        else:
            self.reply({'error': {'message': 'Unexpected route'}}, 404)

    def wait_gate(self, name):
        if not self.server.gate(name).wait(90):
            self.server.record(kind='gate_timeout', gate=name)
            raise TimeoutError(name)

    def start_stream(self):
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream; charset=utf-8')
        self.send_header('Cache-Control', 'no-cache')
        self.send_header('Transfer-Encoding', 'chunked')
        self.end_headers()

    def chunk(self, value):
        data = value.encode()
        self.wfile.write(f'{len(data):x}\r\n'.encode() + data + b'\r\n')
        self.wfile.flush()

    def do_POST(self):
        path = urlsplit(self.path).path
        if path.startswith('/control/release/'):
            self.rfile.read(int(self.headers.get('Content-Length', '0')))
            gate = path.rsplit('/', 1)[-1]
            self.server.record(kind='release', gate=gate)
            self.server.gate(gate).set()
            self.reply({'ok': True})
            return
        try:
            size = int(self.headers.get('Content-Length', '0'))
            if not 0 < size <= 2_000_000:
                self.reply({'error': {'message': 'Invalid size'}}, 400)
                return
            body = json.loads(self.rfile.read(size))
            if path not in ('/v1/chat/completions', '/v1/images/generations'):
                self.server.record(kind='unexpected', path=path)
                self.reply({'error': {'message': 'Unexpected route'}}, 404)
                return
            prompt = body.get('prompt', '') if path.endswith('/generations') else user_text(body)
            self.server.record(kind='request', path=path, prompt=prompt, model=body.get('model'), messages=body.get('messages', []))
            if path.endswith('/generations'):
                if prompt == 'E2E image A':
                    self.wait_gate('image')
                self.reply({'created': 1, 'data': [{'b64_json': PNG, 'revised_prompt': 'E2E image result'}]})
                return
            if prompt == 'E2E unauthorized':
                self.reply({'error': {'message': 'E2E unauthorized fixture'}}, 401)
                return
            self.start_stream()
            if prompt == 'E2E stop':
                self.wait_gate('stop')
            if prompt == 'E2E scroll':
                for i in range(1, 21):
                    self.chunk(event(f'Paragraph {i:02d} fixture text. ' * 4 + '\n\n'))
                self.wait_gate('scroll')
            if prompt == 'E2E disconnect':
                self.chunk(event('E2E partial reply'))
                self.wait_gate('disconnect')
                # Deliberately omit the terminating HTTP chunk and SSE DONE.
                self.close_connection = True
                self.connection.shutdown(socket.SHUT_RDWR)
                return
            if prompt == 'E2E replay A':
                self.wait_gate('replay')
            if prompt != 'E2E empty':
                self.chunk(event('Reply: ' + prompt))
            self.chunk(event(finish='stop'))
            self.chunk('data: [DONE]\n\n')
            self.wfile.write(b'0\r\n\r\n')
            self.wfile.flush()
            self.server.record(kind='complete', prompt=prompt)
        except (BrokenPipeError, ConnectionResetError, TimeoutError, OSError):
            self.close_connection = True


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=8765)
    parser.add_argument('--log', required=True, type=Path)
    args = parser.parse_args()
    args.log.parent.mkdir(parents=True, exist_ok=True)
    with Server(('127.0.0.1', args.port), args.log) as server:
        server.serve_forever()


if __name__ == '__main__':
    main()
