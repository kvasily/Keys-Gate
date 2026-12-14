# Waits for a shell prompt, runs uptime and logs the result.
import re
import skrt

PROMPT = re.compile(r"[$#>] $")

skrt.wait_for(PROMPT, 15000)
skrt.send_line("uptime")
line = skrt.wait_for(re.compile(r"up .*"), 10000)
print(skrt.session["name"] + ": " + line)
