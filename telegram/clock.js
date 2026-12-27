'use strict';

// Each stream has a single wake-up. The database remains the authority and
// atomic claims remain mandatory. Hints from one poller expire after 15 min.
function createClock({ deadline, work, online, report, now, schedule = setTimeout, cancel = clearTimeout }) {
    const reconcile = 900000;
    let timer, running, enabled = false, revision = 0, wakeAt = 0;

    function arm() {
        if (!enabled || running) return;
        cancel(timer);
        timer = schedule(tick, Math.max(0, wakeAt - now()));
        timer.unref?.();
    }
    function changed() {
        revision++;
        wakeAt = 0;
        arm();
    }
    function tick() {
        if (running) return running;
        if (now() < wakeAt) return arm();
        const before = revision;
        running = (async () => {
            if (!online()) return now() + 15000;
            let due = await deadline();
            if (due <= now() && online() && before === revision) {
                await work();
                due = await deadline();
                // A busy sender, unchanged deadline, or another due publication.
                if (due <= now()) return now() + 15000;
            }
            return Math.min(due, now() + reconcile);
        })().catch(error => {
            report(error);
            return now() + 15000;
        }).then(at => {
            running = null;
            wakeAt = before === revision ? at : 0;
            arm();
        });
        return running;
    }
    function start() {
        if (enabled) return;
        enabled = true;
        changed();
    }
    function stop() {
        enabled = false;
        revision++;
        cancel(timer);
        return running;
    }
    return { start, changed, stop, tick };
}

module.exports = { createClock };
