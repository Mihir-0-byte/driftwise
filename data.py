# data.py
# My hand-built dataset of places.
# Both the terminal planner (planner.py) and the website (server.py) read
# this file, so this is the one place to add or change cities.
#
# Structure:  city -> area -> list of places
# Each place is a dictionary with a name, a cost in US dollars, and a type
# ("food", "shopping" or "sightseeing"). Places can also have an "about"
# sentence, which the website shows in the itinerary.
#
# IMPORTANT: the prices below are PLACEHOLDERS (converted from rupees at
# about ₹85 = $1). Replace them with prices you have checked yourself, and
# add more places you actually know.

places = {
    "Pune": {
        "FC Road": [
            {"name": "Vaishali breakfast", "cost": 4, "type": "food"},
            {"name": "FC Road street shopping", "cost": 12, "type": "shopping"},
        ],
        "Old Pune": [
            {"name": "Shaniwar Wada", "cost": 1, "type": "sightseeing"},
            {"name": "Kasba Peth street food", "cost": 2, "type": "food"},
        ],
        "Koregaon Park": [
            {"name": "German Bakery breakfast", "cost": 6, "type": "food"},
            {"name": "Osho Teerth Park walk", "cost": 0, "type": "sightseeing"},
        ],
    },
    "Goa": {
        "North Goa": [
            {"name": "Baga Beach day", "cost": 0, "type": "sightseeing"},
            {"name": "Beach shack lunch", "cost": 7, "type": "food"},
            {"name": "Anjuna flea market", "cost": 18, "type": "shopping"},
        ],
        "South Goa": [
            {"name": "Palolem Beach day", "cost": 0, "type": "sightseeing"},
            {"name": "Colva seafood lunch", "cost": 8, "type": "food"},
        ],
    },
}

# Extra details the website shows in the itinerary: the country, and
# optional "Good to know" tips. Every city in `places` should have an entry.
# If you add a new city, also add its map position in website/globe.js
# (CITY_COORDS) so it gets a pin on the globe.
city_info = {
    "Pune": {"country": "India", "tips": []},
    "Goa": {"country": "India", "tips": []},
}
