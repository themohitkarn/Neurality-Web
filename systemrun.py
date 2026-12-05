import subprocess
import os
import sys
import threading

def stream_output(process, prefix):
    for line in iter(process.stdout.readline, b''):
        sys.stdout.write(f"[{prefix}] {line.decode('utf-8', errors='replace')}")

def run_service(name, cmd, cwd):
    print(f"Starting {name}...")
    process = subprocess.Popen(
        cmd,
        cwd=cwd,
        shell=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT
    )
    thread = threading.Thread(target=stream_output, args=(process, name))
    thread.daemon = True
    thread.start()
    return process

def main():
    base_dir = os.path.abspath(os.path.dirname(__file__))

    services = [
        ("Docker", "docker-compose up postgres redis zookeeper kafka", "fastapi-service"),
        ("Backend", ".venv\\Scripts\\python.exe app.py" if os.path.exists(os.path.join(base_dir, "backend", ".venv")) else "python app.py", "backend"),
        ("Realtime", "npm run dev", "realtime-server"),
        ("FastAPI", ".venv\\Scripts\\uvicorn.exe app.main:app --host 0.0.0.0 --port 8000 --reload" if os.path.exists(os.path.join(base_dir, "fastapi-service", ".venv")) else "uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload", "fastapi-service"),
        ("Frontend", "npm run dev", "frontend")
    ]

    processes = []
    try:
        for name, cmd, folder in services:
            cwd = os.path.join(base_dir, folder)
            if os.path.exists(cwd):
                p = run_service(name, cmd, cwd)
                processes.append(p)
            else:
                print(f"[{name}] Directory {folder} not found, skipping.")

        print("\n=== All systems running! Press Ctrl+C to stop ===\n")
        
        for p in processes:
            p.wait()

    except KeyboardInterrupt:
        print("\nShutting down all systems...")
        for p in processes:
            # On Windows, taskkill /T kills the tree (including child processes spawned by shell=True)
            subprocess.call(['taskkill', '/F', '/T', '/PID', str(p.pid)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            
        print("Stopping Docker containers...")
        subprocess.call('docker-compose stop postgres redis zookeeper kafka', shell=True, cwd=os.path.join(base_dir, "fastapi-service"))
        
        sys.exit(0)

if __name__ == "__main__":
    main()
