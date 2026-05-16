from collections import namedtuple
T = namedtuple('T', ('a', 'b'))
def my_func(self):
    return self.a + self.b
T.my_func = my_func
t = T(1, 2)
print(t.my_func())
