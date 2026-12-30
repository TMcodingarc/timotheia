# bull_family is now timotheia. This shim keeps "import bull_family" and "from bull_family.client import ..." working.
import timotheia as _new
from timotheia import *  # noqa: F401,F403
__path__ = _new.__path__
