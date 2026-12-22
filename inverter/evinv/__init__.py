"""evinv — EV traction-inverter loss and thermal analysis driven by vehicle mission profiles."""
from .simulate import Design, run, summarise
from .mission import load_csv, hill_hold, motor_demand, smooth
__all__ = ['Design', 'run', 'summarise', 'load_csv', 'hill_hold', 'motor_demand', 'smooth']
