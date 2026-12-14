# Waits for a shell prompt, runs uptime and logs the result.
import re
import kg

PROMPT = re.compile(r"[$#>] $")

kg.wait_for(PROMPT, 15000)
kg.send_line("uptime")
line = kg.wait_for(re.compile(r"up .*"), 10000)
print(kg.session["name"] + ": " + line)
