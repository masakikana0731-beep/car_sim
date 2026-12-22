import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
import pytest
from vdyn import VehicleParams

DATA = os.path.join(os.path.dirname(__file__), '..', 'data')

@pytest.fixture(scope='session')
def params():
    return VehicleParams.load(os.path.join(DATA, 'gr86_estimated.json'))
