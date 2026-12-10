"""Recognize a recorded launcher failure before the controller played."""

BARITONE_PORT_ERROR = 'Set MUSHROOM_EXPEDITION_BARITONE_PORT to the path bridge port'


def startup_failure(report, controller=None):
    try:
        actions = report / 'actions.jsonl'
        if actions.is_file() and actions.stat().st_size:
            return None
        if controller is None:
            controller = (report / 'controller.log').read_text(errors='replace')
    except OSError:
        return None
    return next((line.strip() for line in controller.splitlines()
                 if line.lstrip().startswith('AssertionError') and BARITONE_PORT_ERROR in line), None)
